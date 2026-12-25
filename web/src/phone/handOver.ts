import { download } from "../editor/project";

/** A file for the user: to the phone's share sheet (photos, chat) if it takes it, or among the downloads. */
export async function handOver(name: string, data: Blob) {
  const file = new File([data], name, { type: data.type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      return await navigator.share({ files: [file] });
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
    }
  }
  download(name, data);
}
