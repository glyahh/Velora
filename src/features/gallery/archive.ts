export const limit = 128 * 1024 * 1024;
export type Unpacked = {files:Record<string,Uint8Array>} | {error:string};
export function checkName(path: string) {
  if (
    path.length > 240 ||
    !path.split("/").every((name) => /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name))
  )
    throw new Error("文件名仅支持英文、数字、短横线、下划线和扩展名");
}
