export function GLDriver(GL: WebGLRenderingContext | WebGL2RenderingContext): string {
  const Debug = GL.getExtension('WEBGL_debug_renderer_info');
  return String(GL.getParameter(Debug?.UNMASKED_RENDERER_WEBGL ?? GL.RENDERER));
}
