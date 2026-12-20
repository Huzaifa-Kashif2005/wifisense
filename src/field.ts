/**
 * WebGL radio field. The router's wave and the wave scattered by the person are summed per pixel,
 * each scaled by a wall-loss map traced from its source, so shadows and fringes follow the plan.
 * Wavelength is drawn about 4× larger than the real 12.3 cm so single crests stay visible.
 */
import type { House, Pt } from './plan';

/** `quality` drops below 1 when the machine cannot hold 60 frames a second. */
export interface View { quality: number; scale: number; ox: number; oy: number; w: number; h: number; dpr: number }

const VERT = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
const FRAG = `
precision highp float;
uniform vec2 uOff, uTx, uBody; uniform float uScale, uH, uT, uOn, uAct;
uniform sampler2D uLossTx, uLossBody;
const float K = 6.28318 / 0.52;
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main(){
  vec2 w = (vec2(gl_FragCoord.x, uH - gl_FragCoord.y) - uOff) / uScale;
  vec2 uv = (w + 2.05) / vec2(16., 12.);
  vec2 e = smoothstep(vec2(-.12), vec2(.12), uv) * (1. - smoothstep(vec2(.88), vec2(1.12), uv));
  float r = distance(w, uTx), q = distance(w, uBody);
  float a = texture2D(uLossTx, uv).r / (1. + .22 * r);
  float b = texture2D(uLossBody, uv).r * exp(-q * .55) * uOn * (.35 + .65 * uAct);
  float p1 = K * r - uT * 4.2, p2 = K * (distance(uTx, uBody) + q) - uT * 4.2;
  float crest1 = pow(.5 + .5 * cos(p1), 7.), crest2 = pow(.5 + .5 * cos(p2), 5.);
  float fringe = .5 + .5 * cos(p1 - p2);
  float v = a * a * .16 + crest1 * a * .13 + b * (.16 + .42 * crest2) + sqrt(a * b) * fringe * .20;
  v *= e.x * e.y;
  vec3 gold = mix(vec3(.60, .36, .13), vec3(.96, .73, .40), clamp(v * 1.8, 0., 1.));
  vec3 col = vec3(.0314, .0314, .0392) + gold * v * .85 + (hash(gl_FragCoord.xy) - .5) / 255.;
  gl_FragColor = vec4(col, 1.);
}`;

export const TXW = 160, TXH = 120, BW = 80, BH = 60;
type Uniform = 'uOff' | 'uTx' | 'uBody' | 'uScale' | 'uH' | 'uT' | 'uOn' | 'uAct' | 'uLossTx' | 'uLossBody';

export class Field {
  private gl: WebGLRenderingContext | null;
  private u = {} as Record<Uniform, WebGLUniformLocation | null>;
  private texTx: WebGLTexture | null = null; private texBody: WebGLTexture | null = null;
  /** How much signal reaches each cell from the router, and from the person. The 3D view reads these too. */
  readonly txData = new Uint8Array(TXW * TXH); readonly bodyData = new Uint8Array(BW * BH); txVersion = 0;
  private frame = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.gl = this.context();
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.gl = null; });
    canvas.addEventListener('webglcontextrestored', () => { this.gl = this.context(); this.init(); });
    this.init();
  }
  private context(): WebGLRenderingContext | null {
    return this.canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  }

  private init(): void {
    const gl = this.gl; if (!gl) return;
    const prog = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
      const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(prog, s);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.error(gl.getProgramInfoLog(prog)); this.gl = null; return; }
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const names: Uniform[] = ['uOff', 'uTx', 'uBody', 'uScale', 'uH', 'uT', 'uOn', 'uAct', 'uLossTx', 'uLossBody'];
    for (const n of names) this.u[n] = gl.getUniformLocation(prog, n);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.texTx = this.texture(0); this.texBody = this.texture(1);
    gl.uniform1i(this.u.uLossTx, 0); gl.uniform1i(this.u.uLossBody, 1);
    this.upload(0, this.texTx, TXW, TXH, this.txData); this.upload(1, this.texBody, BW, BH, this.bodyData);
  }

  private texture(unit: number): WebGLTexture | null {
    const gl = this.gl!, t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
    return t;
  }
  private upload(unit: number, t: WebGLTexture | null, w: number, h: number, data: Uint8Array): void {
    const gl = this.gl!; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, w, h, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, data);
  }

  private trace(house: House, from: Pt, w: number, h: number, out: Uint8Array): void {
    const sx = 16 / w, sy = 12 / h;
    for (let j = 0, i = 0; j < h; j++) for (let k = 0; k < w; k++, i++)
      out[i] = 255 * 10 ** (-house.lossDb(from.x, from.y, (k + 0.5) * sx - 2.05, (j + 0.5) * sy - 2.05) / 20);
  }

  /** Re-trace the router's coverage. Call after walls, doors or the router change. */
  retrace(house: House): void {
    this.trace(house, house.plan.tx, TXW, TXH, this.txData); this.txVersion++;
    if (this.gl) this.upload(0, this.texTx, TXW, TXH, this.txData);
  }

  /** Re-trace around the person, on every other frame. True when the data changed. */
  follow(house: House, at: Pt): boolean { if (this.frame++ % 2) return false; this.trace(house, at, BW, BH, this.bodyData); return true; }

  draw(v: View, house: House, body: Pt | null, activity: number, time: number): void {
    const gl = this.gl, c = this.canvas, s = Math.min(v.dpr, 1) * v.quality;
    const w = Math.round(v.w * s), h = Math.round(v.h * s);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    if (!gl) return;
    if (body && this.follow(house, body)) this.upload(1, this.texBody, BW, BH, this.bodyData);
    const tx = house.plan.tx, u = this.u;
    gl.viewport(0, 0, w, h);
    gl.uniform2f(u.uOff, v.ox * s, v.oy * s); gl.uniform1f(u.uScale, v.scale * s); gl.uniform1f(u.uH, h);
    gl.uniform2f(u.uTx, tx.x, tx.y); gl.uniform2f(u.uBody, body?.x ?? 0, body?.y ?? 0);
    gl.uniform1f(u.uT, time); gl.uniform1f(u.uOn, body ? 1 : 0); gl.uniform1f(u.uAct, activity);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
