// Draws an assembly. One WebGL context serves every picture on the page: it draws, and the result is copied to
// the canvas of the picture. Nothing is drawn while nothing changes.
import { block, outline, rod } from './mesh.ts';
import { frustum, lookAt, multiply, ortho, unit, type Mat4, type Vec3 } from './math.ts';
import { BENCH_FRAGMENT, BENCH_VERTEX, GHOST_FRAGMENT, GHOST_VERTEX, MAX_PARTS, PART_FRAGMENT, PART_VERTEX, ROD_FRAGMENT, SHADOW_FRAGMENT, SHADOW_VERTEX } from './shaders.ts';

export interface Shape { id: string; halfWidth: number; halfDepth: number; height: number }
export interface DrawnPart {
  id: string;
  /** Middle of the lid. */
  at: Vec3;
  there: number;
  ghost: number;
  chosen: number; needed: number; user: number; pointed: number; dim: number;
}
export interface DrawnRod { x: number; z: number; from: number; to: number; there: number; lit: number; dim: number }
export interface Picture {
  width: number; height: number;
  parts: DrawnPart[]; rods: DrawnRod[];
  eye: Vec3; target: Vec3;
  /** Left, right, bottom and top of the window, as tangents. */
  window: [number, number, number, number];
  heat: number; pulse: number; lines: number;
}

const CORNER = 0.2;
const KEY: Vec3 = unit([-0.52, 0.92, -0.10]);
const SHADOW = 2048;

interface Buffer { vao: WebGLVertexArrayObject; count: number }
type Program = { use(): void; at(name: string): WebGLUniformLocation | null };

export class Renderer {
  readonly canvas = document.createElement('canvas');
  readonly #gl: WebGL2RenderingContext;
  readonly #programs: Record<'part' | 'rod' | 'bench' | 'ghost' | 'shadow' | 'rodShadow', Program>;
  readonly #blocks = new Map<string, Buffer & { shape: Shape; cell: number; outline: Buffer }>();
  readonly #rod: Buffer;
  readonly #bench: Buffer;
  readonly #shadow: WebGLFramebuffer;
  readonly #sheet: WebGLTexture;

  /** Returns nothing where WebGL 2 is not available. The page then keeps its still picture. */
  static async create(shapes: Shape[], faces: Record<string, string>): Promise<Renderer | undefined> {
    try {
      const renderer = new Renderer(shapes);
      await renderer.#engrave(shapes.map(({ id }) => faces[id]!));
      return renderer;
    } catch {
      return undefined;
    }
  }

  private constructor(shapes: Shape[]) {
    const gl = this.canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: 'default' });
    if (!gl) throw new Error('WebGL 2 is not available');
    this.#gl = gl;
    this.#programs = {
      part: this.#program(PART_VERTEX, PART_FRAGMENT), rod: this.#program(PART_VERTEX.replace('aPosition + uOffset', 'vec3(aPosition.x, mix(uOffset.y, uTop, aPosition.y), aPosition.z) + vec3(uOffset.x, 0.0, uOffset.z)').replace('uniform vec3 uOffset;', 'uniform vec3 uOffset; uniform float uTop;'), ROD_FRAGMENT),
      bench: this.#program(BENCH_VERTEX, BENCH_FRAGMENT), ghost: this.#program(GHOST_VERTEX, GHOST_FRAGMENT), shadow: this.#program(SHADOW_VERTEX, SHADOW_FRAGMENT),
      rodShadow: this.#program(SHADOW_VERTEX.replace('aPosition + uOffset', 'vec3(aPosition.x, mix(uOffset.y, uTop, aPosition.y), aPosition.z) + vec3(uOffset.x, 0.0, uOffset.z)').replace('uniform vec3 uOffset;', 'uniform vec3 uOffset; uniform float uTop;'), SHADOW_FRAGMENT),
    };
    shapes.forEach((shape, cell) => {
      const mesh = block(shape.halfWidth, shape.halfDepth, shape.height, CORNER);
      const line = outline(shape.halfWidth, shape.halfDepth, CORNER);
      this.#blocks.set(shape.id, { shape, cell, ...this.#buffer(mesh.data, [3, 3], mesh.index), outline: this.#buffer(line, [3, 1]) });
    });
    const upright = rod(0.052);
    this.#rod = this.#buffer(upright.data, [3, 3], upright.index);
    this.#bench = this.#buffer(new Float32Array([-10, 0, -10, 10, 0, -10, 10, 0, 10, -10, 0, 10]), [3], new Uint16Array([0, 1, 2, 0, 2, 3]));

    const depth = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, depth);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW, SHADOW);
    for (const [name, value] of [[gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, name, value);
    this.#shadow = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#shadow);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, depth);
    this.#sheet = gl.createTexture()!;
  }

  #program(vertex: string, fragment: string): Program {
    const gl = this.#gl;
    const program = gl.createProgram()!;
    for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(kind)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = [gl.getProgramInfoLog(program), ...(gl.getAttachedShaders(program) ?? []).map((shader) => gl.getShaderInfoLog(shader))].join('\n');
      console.warn(log);
      throw new Error(log);
    }
    const places = new Map<string, WebGLUniformLocation | null>();
    return {
      use: () => gl.useProgram(program),
      at: (name) => {
        if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name));
        return places.get(name)!;
      },
    };
  }

  #buffer(data: Float32Array, sizes: number[], index?: Uint16Array): Buffer {
    const gl = this.#gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const stride = sizes.reduce((sum, size) => sum + size, 0);
    let offset = 0;
    sizes.forEach((size, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride * 4, offset * 4);
      offset += size;
    });
    if (index) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    }
    gl.bindVertexArray(null);
    return { vao, count: index?.length ?? data.length / stride };
  }

  /** Puts the signs of all parts on one sheet of 4 by 4 cells. */
  async #engrave(faces: string[]): Promise<void> {
    const size = 1024;
    const cell = size / 4;
    const style = '*{fill:none;stroke:#fff;stroke-width:3.6;stroke-linecap:round;stroke-linejoin:round}.heavy{stroke-width:7}.solid{fill:#fff;stroke:none}.hearth{fill:none}';
    const body = faces.map((face, i) => `<svg x="${(i % 4) * cell + cell * 0.04}" y="${Math.floor(i / 4) * cell + cell * 0.04}" width="${cell * 0.92}" height="${cell * 0.92}" viewBox="0 0 100 100">${face}</svg>`).join('');
    const image = new Image(size, size);
    image.src = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><style>${style}</style><rect width="100%" height="100%" style="fill:#000;stroke:none"/>${body}</svg>`)}`;
    await image.decode();
    const sheet = document.createElement('canvas');
    sheet.width = sheet.height = size;
    sheet.getContext('2d')!.drawImage(image, 0, 0, size, size);
    const gl = this.#gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.#sheet);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sheet);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const more = gl.getExtension('EXT_texture_filter_anisotropic');
    if (more) gl.texParameteri(gl.TEXTURE_2D, more.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  }

  draw(picture: Picture): void {
    const gl = this.#gl;
    const { width, height, parts, rods, eye, target } = picture;
    if (this.canvas.width < width || this.canvas.height < height) {
      this.canvas.width = Math.max(this.canvas.width, width);
      this.canvas.height = Math.max(this.canvas.height, height);
    }
    const near = 8;
    const [left, right, bottom, top] = picture.window.map((value) => value * near) as [number, number, number, number];
    const view = multiply(frustum(left, right, bottom, top, near, 90), lookAt(eye, target));
    const middle: Vec3 = [0, 2.6, 0];
    const light = multiply(ortho(7.4, 1, 40), lookAt([middle[0] + KEY[0] * 18, middle[1] + KEY[1] * 18, middle[2] + KEY[2] * 18], middle));
    const solid = parts.filter((part) => part.there > 0.01);

    // What the lamp sees.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#shadow);
    gl.viewport(0, 0, SHADOW, SHADOW);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    const shade = this.#programs.shadow;
    shade.use();
    gl.uniformMatrix4fv(shade.at('uLight'), false, light);
    for (const part of solid) {
      gl.uniform3fv(shade.at('uOffset'), part.at);
      gl.uniform1f(shade.at('uThere'), part.there);
      this.#elements(this.#blocks.get(part.id)!);
    }
    const thin = this.#programs.rodShadow;
    thin.use();
    gl.uniformMatrix4fv(thin.at('uLight'), false, light);
    for (const item of rods) {
      gl.uniform3f(thin.at('uOffset'), item.x, item.from, item.z);
      gl.uniform1f(thin.at('uTop'), item.to);
      gl.uniform1f(thin.at('uThere'), item.there);
      this.#elements(this.#rod);
    }

    // The picture, in the lower left corner of the shared canvas.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const rects = new Float32Array(MAX_PARTS * 4);
    const spans = new Float32Array(MAX_PARTS * 3);
    solid.forEach((part, i) => {
      const { halfWidth, halfDepth, height: thick } = this.#blocks.get(part.id)!.shape;
      rects.set([part.at[0] - halfWidth, part.at[2] - halfDepth, part.at[0] + halfWidth, part.at[2] + halfDepth], i * 4);
      spans.set([part.at[1] - thick, part.at[1], part.there], i * 3);
    });
    const hearth = parts.find((part) => part.id === 'foundation')?.at ?? [0, 0.6, 0];
    const light3d = (program: Program) => {
      program.use();
      gl.uniformMatrix4fv(program.at('uView'), false, view as Mat4);
      gl.uniformMatrix4fv(program.at('uLight'), false, light);
      gl.uniform3fv(program.at('uEye'), eye);
      gl.uniform3fv(program.at('uKey'), KEY);
      gl.uniform1i(program.at('uShadowMap'), 1);
      gl.uniform4fv(program.at('uRects'), rects);
      gl.uniform3fv(program.at('uSpans'), spans);
      gl.uniform1i(program.at('uCount'), solid.length);
      gl.uniform3f(program.at('uHearth'), hearth[0], hearth[1] + 0.35, hearth[2]);
      gl.uniform1f(program.at('uHeat'), picture.heat);
    };

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.CULL_FACE);
    gl.depthMask(false);
    const bench = this.#programs.bench;
    light3d(bench);
    gl.uniform1f(bench.at('uLines'), picture.lines);
    this.#elements(this.#bench);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);

    const program = this.#programs.part;
    light3d(program);
    gl.uniform1i(program.at('uSheet'), 0);
    for (const part of solid) {
      const { shape, cell, ...buffer } = this.#blocks.get(part.id)!;
      gl.uniform3fv(program.at('uOffset'), part.at);
      gl.uniform4f(program.at('uFoot'), shape.halfWidth, shape.halfDepth, shape.height, CORNER);
      gl.uniform2f(program.at('uCell'), cell % 4, Math.floor(cell / 4));
      gl.uniform1f(program.at('uSign'), part.id === 'foundation' ? 2.6 : Math.min(shape.halfWidth, shape.halfDepth) * 1.24);
      gl.uniform4f(program.at('uState'), part.chosen, part.needed, part.user, part.pointed);
      gl.uniform1f(program.at('uDim'), part.dim);
      gl.uniform1f(program.at('uThere'), part.there);
      gl.uniform1f(program.at('uCore'), part.id === 'foundation' ? 1 : 0);
      gl.uniform3f(program.at('uTint'), 1, 1, 1);
      this.#elements(buffer);
    }

    const upright = this.#programs.rod;
    light3d(upright);
    gl.uniform1f(upright.at('uPulse'), picture.pulse);
    for (const item of rods) {
      gl.uniform3f(upright.at('uOffset'), item.x, item.from, item.z);
      gl.uniform1f(upright.at('uTop'), item.to);
      gl.uniform1f(upright.at('uLit'), item.lit);
      gl.uniform1f(upright.at('uDim'), item.dim);
      gl.uniform1f(upright.at('uThere'), item.there);
      this.#elements(this.#rod);
    }

    const ghosts = parts.filter((part) => part.ghost > 0.01);
    if (ghosts.length) {
      const dashed = this.#programs.ghost;
      dashed.use();
      gl.uniformMatrix4fv(dashed.at('uView'), false, view);
      for (const part of ghosts) {
        const { outline: line } = this.#blocks.get(part.id)!;
        gl.uniform4f(dashed.at('uColor'), 0.62 + part.pointed * 0.33, 0.57 + part.pointed * 0.06, 0.47 - part.pointed * 0.27, part.ghost * (0.75 + part.pointed * 0.25));
        gl.bindVertexArray(line.vao);
        gl.uniform3f(dashed.at('uOffset'), ...part.at);
        gl.drawArrays(gl.LINE_STRIP, 0, line.count);
      }
    }
    gl.bindVertexArray(null);
  }

  #elements({ vao, count }: Buffer): void {
    this.#gl.bindVertexArray(vao);
    this.#gl.drawElements(this.#gl.TRIANGLES, count, this.#gl.UNSIGNED_SHORT, 0);
  }

  /** Copies the last picture to a canvas of the page. */
  copy(to: CanvasRenderingContext2D, width: number, height: number): void {
    to.clearRect(0, 0, width, height);
    to.drawImage(this.canvas, 0, this.canvas.height - height, width, height, 0, 0, width, height);
  }
}
