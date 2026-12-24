import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowRight, ImagePlus, Loader2, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "../../lib/api.js";
import { uploadAssetWithFallback } from "../../lib/directUpload.js";
import { useToast } from "../../lib/toast.jsx";
import { cx, Thumb } from "./primitives.jsx";

const ACCEPT = "image/jpeg,image/png,image/webp,image/avif";
const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Uploads images to the admin API and returns their URLs.
 * value: string[] of URLs. multiple=false keeps a single image.
 */
export default function ImageUploader({ value = [], onChange, multiple = true, max = 8, aspect = "aspect-square", label = "Upload images", uploadPath = "/uploads", sigmaId = "" }) {
  const input = useRef(null);
  const toast = useToast();
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);

  const handleFiles = async (fileList) => {
    let files = Array.from(fileList || []);
    if (!files.length) return;
    const tooBig = files.filter((file) => file.size > MAX_BYTES);
    if (tooBig.length) toast.error(`${tooBig.map((file) => file.name).join(", ")} ${tooBig.length === 1 ? "is" : "are"} over 5 MB.`);
    files = files.filter((file) => file.size <= MAX_BYTES);
    const room = multiple ? max - value.length : 1;
    if (room <= 0) return toast.error(`You can add up to ${max} images.`);
    files = files.slice(0, room);
    if (!files.length) return undefined;
    setUploading(true);
    try {
      let uploaded = [];
      if (sigmaId) {
        for (const file of files) {
          const result = await uploadAssetWithFallback({
            sigmaId,
            kind: "photo",
            file,
            apiClient: api,
            fallbackUpload: async () => ({ file: (await api.upload([file], uploadPath))[0] }),
          });
          if (result?.file) uploaded.push(result.file);
        }
      } else {
        uploaded = await api.upload(files, uploadPath);
      }
      const dupCount = uploaded.filter((file) => file.duplicate || file.alreadyStored).length;
      if (dupCount > 0) {
        toast.info(dupCount === 1
          ? "You already stored it."
          : `${dupCount} duplicate file(s) skipped — you already stored them.`);
      }
      const urls = [...new Set(uploaded.map((file) => file.url))];
      if (multiple) {
        const merged = [...value];
        for (const url of urls) {
          if (!merged.includes(url)) merged.push(url);
        }
        onChange(merged);
      } else {
        onChange(urls.slice(0, 1));
      }
    } catch (error) {
      toast.error(error);
    } finally {
      setUploading(false);
      if (input.current) input.current.value = "";
    }
    return undefined;
  };

  const move = (index, delta) => {
    const next = [...value];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item);
    onChange(next);
  };

  const canAdd = multiple ? value.length < max : value.length === 0;

  return (
    <div className={cx("grid gap-3", multiple ? "grid-cols-3 sm:grid-cols-4" : "grid-cols-1")}>
      <AnimatePresence initial={false}>
        {value.map((url, index) => (
          <motion.div key={url} layout initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9 }} className={cx("group relative overflow-hidden rounded-2xl", aspect)}>
            <Thumb src={url} className="size-full rounded-2xl" />
            {multiple && index === 0 && <span className="absolute left-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-semibold text-white backdrop-blur">Cover</span>}
            <div className="absolute inset-x-0 bottom-0 flex justify-between gap-1 bg-gradient-to-t from-black/80 to-transparent p-1.5 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100">
              <div className="flex gap-1">
                {multiple && index > 0 && (
                  <button type="button" onClick={() => move(index, -1)} className="grid size-7 place-items-center rounded-lg bg-white/15 text-white hover:bg-white/25" aria-label="Move image earlier">
                    <ArrowLeft className="size-3.5" />
                  </button>
                )}
                {multiple && index < value.length - 1 && (
                  <button type="button" onClick={() => move(index, 1)} className="grid size-7 place-items-center rounded-lg bg-white/15 text-white hover:bg-white/25" aria-label="Move image later">
                    <ArrowRight className="size-3.5" />
                  </button>
                )}
              </div>
              <button type="button" onClick={() => onChange(value.filter((_, i) => i !== index))} className="grid size-7 place-items-center rounded-lg bg-bad/70 text-white hover:bg-bad" aria-label="Remove image">
                <Trash2 className="size-3.5" />
              </button>
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
      {canAdd && (
        <button
          type="button"
          onClick={() => input.current?.click()}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            handleFiles(event.dataTransfer.files);
          }}
          disabled={uploading}
          className={cx(
            "flex flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed p-3 text-center text-xs transition",
            aspect,
            dragging ? "border-accent bg-accent/10 text-accent-2" : "border-white/15 bg-black/20 text-ink-3 hover:border-accent/50 hover:text-ink-2",
          )}
        >
          {uploading ? <Loader2 className="size-5 animate-spin" /> : <ImagePlus className="size-5" />}
          <span className="font-medium">{uploading ? "Uploading…" : label}</span>
          <span className="text-[10px] text-ink-3">JPG, PNG, WebP · 5 MB</span>
        </button>
      )}
      <input ref={input} type="file" accept={ACCEPT} multiple={multiple} className="hidden" onChange={(event) => handleFiles(event.target.files)} />
    </div>
  );
}
