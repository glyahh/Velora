import { unzipSync } from "fflate";
import { checkName, limit, type Unpacked } from "./archive";

self.onmessage = async (event: MessageEvent<File>) => {
  const names = new Set<string>();
  let size = 0;
  try {
    const files = unzipSync(new Uint8Array(await event.data.arrayBuffer()), {
      filter(file) {
        if (file.name.endsWith("/")) return false;
        checkName(file.name);
        size += file.originalSize;
        if (size > limit || names.size >= 1024) throw Error("请将素材整理到 128 MiB 和 1024 个文件以内");
        if (names.has(file.name)) throw Error("存在重名文件");
        names.add(file.name);
        return true;
      },
    });
    self.postMessage({ files } satisfies Unpacked, { transfer: Object.values(files).map(file => file.buffer) });
  } catch(error) {
    self.postMessage({error:String(error)} satisfies Unpacked);
  }
};
