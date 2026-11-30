/* Optional WebGL compositor for the board background + cached content layer.
   The grid/dots background is generated procedurally in the fragment shader,
   so pan/zoom only updates uniforms instead of re-rasterising a full-screen
   canvas. Falls back to the 2D renderer when WebGL is unavailable. */

const VERTEX = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = vec2((aPos.x + 1.0) * 0.5, 1.0 - (aPos.y + 1.0) * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 vUv;
uniform sampler2D uContent;
uniform vec2 uResolution;
uniform vec2 uSpacing;
uniform vec2 uOffset;
uniform vec3 uBg;
uniform vec3 uGrid;
uniform float uStyle;
uniform float uDot;
void main() {
  vec2 p = vUv * uResolution;
  vec3 color = uBg;
  if (uStyle > 0.5) {
    vec2 q = mod(p - uOffset, uSpacing);
    vec2 d = min(q, uSpacing - q);
    if (uStyle < 1.5) {
      float dist = length(d);
      float mask = 1.0 - smoothstep(uDot - 0.9, uDot + 0.9, dist);
      color = mix(color, uGrid, mask);
    } else {
      float mask = 1.0 - smoothstep(0.7, 1.6, min(d.x, d.y));
      color = mix(color, uGrid, mask);
    }
  }
  vec4 fg = texture2D(uContent, vUv);
  gl_FragColor = vec4(mix(color, fg.rgb, fg.a), 1.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function createWebglLayer(canvas) {
  if (!canvas) return null;
  const gl = canvas.getContext('webgl', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
  });
  if (!gl) return null;

  const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  if (!vs || !fs) return null;
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW,
  );
  const pos = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);

  const uniforms = {
    content: gl.getUniformLocation(program, 'uContent'),
    resolution: gl.getUniformLocation(program, 'uResolution'),
    spacing: gl.getUniformLocation(program, 'uSpacing'),
    offset: gl.getUniformLocation(program, 'uOffset'),
    bg: gl.getUniformLocation(program, 'uBg'),
    grid: gl.getUniformLocation(program, 'uGrid'),
    style: gl.getUniformLocation(program, 'uStyle'),
    dot: gl.getUniformLocation(program, 'uDot'),
  };

  const contentTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, contentTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(uniforms.content, 0);

  let width = 0;
  let height = 0;
  let contentKey = '';
  let textureValid = false;

  function resize(nextWidth, nextHeight) {
    if (width === nextWidth && height === nextHeight) return;
    width = nextWidth;
    height = nextHeight;
    canvas.width = width;
    canvas.height = height;
    gl.viewport(0, 0, width, height);
    gl.uniform2f(uniforms.resolution, width, height);
    textureValid = false;
  }

  function draw(contentCanvas, background, nextContentKey) {
    if (!contentCanvas) return;
    resize(contentCanvas.width, contentCanvas.height);
    if (!textureValid || nextContentKey !== contentKey) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, contentTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, contentCanvas);
      contentKey = nextContentKey;
      textureValid = true;
    }
    const bg = background?.color || [0.96, 0.96, 0.97];
    gl.uniform3f(uniforms.bg, bg[0], bg[1], bg[2]);
    const grid = background?.grid || bg;
    gl.uniform3f(uniforms.grid, grid[0], grid[1], grid[2]);
    gl.uniform1f(uniforms.style, background?.style || 0);
    gl.uniform2f(uniforms.spacing, background?.spacing?.[0] || 24, background?.spacing?.[1] || 24);
    gl.uniform2f(uniforms.offset, background?.offset?.[0] || 0, background?.offset?.[1] || 0);
    gl.uniform1f(uniforms.dot, background?.dot || 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, contentTex);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  return { draw, resize, gl };
}
