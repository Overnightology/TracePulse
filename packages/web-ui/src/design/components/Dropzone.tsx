import { useRef, useState, type DragEvent } from "react";

export function Dropzone(props: {
  label: string;
  multiple?: boolean;
  files: File[];
  onFiles: (files: File[]) => void;
  onRemove: (index: number) => void;
  onClear?: () => void;
  testId: string;
}) {
  const { label, multiple = false, files, onFiles, onRemove, onClear, testId } = props;
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const take = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const picked = Array.from(list);
    onFiles(multiple ? picked : picked.slice(0, 1));
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    take(e.dataTransfer.files);
  };
  return (
    <div className="tp-dropzone-wrap">
      <div
        className={`tp-dropzone ${over ? "is-over" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <button type="button" className="tp-dropzone-button" onClick={() => input.current?.click()}>
          <span className="tp-dropzone-title">{label}</span>
          <span className="tp-dropzone-hint">{multiple ? "Drop or choose .ab1 files" : "Drop or choose an .ab1 file"}</span>
        </button>
        <input
          ref={input}
          type="file"
          accept=".ab1"
          multiple={multiple}
          className="tp-visually-hidden"
          data-testid={testId}
          onChange={(e) => {
            take(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      {files.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
          {multiple && files.length > 1 && (
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "var(--fs-xs)", color: "var(--text-3)" }}>
              <span>{files.length} files added</span>
              {onClear && (
                <button type="button" className="tp-linkbutton" onClick={onClear}>
                  Clear all
                </button>
              )}
            </div>
          )}
          <ul className="tp-file-list">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className="tp-file">
                <span className="mono">{f.name}</span>
                <button type="button" className="tp-file-remove" aria-label={`Remove ${f.name}`} onClick={() => onRemove(i)}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
