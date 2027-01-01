export const limit = 128 * 1024 * 1024;
export type Unpacked = {files:Record<string,Uint8Array>} | {error:string};
const encoder = new TextEncoder();
const validSegment = /^[A-Za-z0-9_.\-\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}\u{30000}-\u{3347f}]+$/u;
const device = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function checkName(path: string) {
  if (
    encoder.encode(path).length > 240 ||
    !path.split("/").every((name) =>
      validSegment.test(name) && !name.startsWith(".") && !name.endsWith(".") && !device.test(name)
    )
  )
    throw new Error("请用中文、英文、数字、短横线、下划线和扩展名命名，并避开系统保留名称及过长路径");
}
