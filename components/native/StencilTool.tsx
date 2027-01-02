"use client";

import { type CSSProperties, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  DEFAULT_PARAMS,
  applyBridges,
  bridgeAt,
  convert,
  countIslands,
  download,
  loadImage,
  renderCanvas,
  sampleImage,
  suggestBridges,
  toPdf,
  toSvg,
  type Bridge,
  type Mask,
  type StencilParams,
} from "@/lib/stencil-core";
import { formatMessage, type UiStrings } from "@/lib/ui-strings";

const MAX_BYTES = 25 * 1024 * 1024;
const GOOD_TYPES = ["image/png", "image/jpeg", "image/webp"];

type ToolState = "idle" | "ready" | "working" | "success" | "error" | "empty";

type Source = { name: string; url: string; img: HTMLImageElement; sample: boolean };

const STAGE_SHARE: [keyof UiStrings, number][] = [
  ["stageLoad", 15],
  ["stageDetail", 35],
  ["stageThreshold", 60],
  ["stageDenoise", 75],
  ["stageBridge", 90],
  ["stageRender", 100],
];

export default function StencilTool({
  ui,
  id = "tool",
  sampleOnMount = false,
}: {
  ui: UiStrings;
  id?: string;
  sampleOnMount?: boolean;
}) {
  const [source, setSource] = useState<Source | null>(null);
  const [params, setParams] = useState<StencilParams>({ ...DEFAULT_PARAMS, lineWidth: 4 });
  const [state, setState] = useState<ToolState>("idle");
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [stageKey, setStageKey] = useState<keyof UiStrings | null>(null);
  const [progress, setProgress] = useState(0);
  const [mask, setMask] = useState<Mask | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [bridgeWidth, setBridgeWidth] = useState(2);
  const [edits, setBridges] = useState<Bridge[]>([]);
  const [pdfW, setPdfW] = useState("20");
  const [pdfH, setPdfH] = useState("14");
  const [convertedAt, setConvertedAt] = useState("");
  const [moving, setMoving] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState<"png" | "svg" | "pdf" | null>(null);
  const [exportErrorKey, setExportErrorKey] = useState<string | null>(null);
  const lastExportKind = useRef<"png" | "svg" | "pdf">("png");
  const gate = useRef(0);
  // Synchronous locks: a second click in the same frame (before React has
  // re-rendered with the new busy state) must not start a second run/export.
  const workingLock = useRef(false);
  const exportLock = useRef(false);
  const fileUrl = useRef("");
  const regenerate = useRef(false);
  const lineWidth = params.lineWidth;
  const centimeters = (v: string) => Math.max(1, Math.min(200, Number(v) || 1));
  const bridges = useMemo(() => !mask ? [] : edits.map((bar) => {
    const span = bar.dx ? mask.height : mask.width;
    const cm = centimeters(bar.dx ? pdfH : pdfW);
    const thickness = Math.min(span, Math.max(1, Math.round(bridgeWidth * 2.54 * span / (72 * cm))));
    return { ...bar, thickness };
  }), [bridgeWidth, edits, mask, pdfH, pdfW]);
  const stats = useMemo(() => {
    if (!mask || state !== "success") return null;
    const current = applyBridges(mask, bridges);
    return {
      islands: countIslands(current),
      black: current.data.reduce((n, v) => n + v, 0),
      total: current.data.length,
    };
  }, [mask, bridges, state]);
  const [dragOver, setDragOver] = useState(false);

  // Per-instance size ids. More than one tool can render in the same document
  // (the hero tool and the worked-example tool), and the `id` prop alone is not
  // unique: with a shared id the second result's Width/Height labels point at
  // the first tool's inputs, so the click scrolls nowhere and reads as dead.
  const instanceId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const widthInputId = `${id}-${instanceId}-w`;
  const heightInputId = `${id}-${instanceId}-h`;

  const fileInputRef = useRef<HTMLInputElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);

  const reset = useCallback(() => {
    gate.current++;
    regenerate.current = false;
    if (fileUrl.current) URL.revokeObjectURL(fileUrl.current);
    fileUrl.current = "";
    setSource(null);
    setMask(null);
    setBridges([]);
    setMoving(null);
    setErrorKey(null);
    setStageKey(null);
    // A cancelled export must not leave its busy flag behind: the next
    // stencil's download buttons would stay disabled for the whole session.
    setExportBusy(null);
    setExportErrorKey(null);
    setState("idle");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, []);

  useEffect(() => () => {
    gate.current++;
    if (fileUrl.current) URL.revokeObjectURL(fileUrl.current);
  }, []);

  const pick = useCallback(async (file: File | null, sample = false) => {
    if (!file) return;
    reset();
    const epoch = gate.current;
    function reject(reason: "errorSize" | "errorType" | "errorDecode") {
      if (epoch !== gate.current) return;
      if (fileUrl.current) URL.revokeObjectURL(fileUrl.current);
      fileUrl.current = "";
      setErrorKey(reason);
      setState("error");
    }
    if (file.size > MAX_BYTES) return reject("errorSize");
    if ((file.type && !GOOD_TYPES.includes(file.type)) || !/\.(png|jpe?g|webp)$/i.test(file.name)) {
      return reject("errorType");
    }
    try {
      const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
      if (gate.current !== epoch) return;
      const sig = String.fromCharCode(...head);
      const type = sig.startsWith("\x89PNG\r\n\x1a\n") ? "image/png"
        : sig.startsWith("\xff\xd8\xff") ? "image/jpeg"
        : sig.startsWith("RIFF") && sig.slice(8, 12) === "WEBP" ? "image/webp" : "";
      if (!type || (file.type && type !== file.type)) return reject("errorDecode");
      const url = URL.createObjectURL(file);
      fileUrl.current = url;
      const img = await loadImage(url);
      if (epoch !== gate.current) return;
      const aspect = img.naturalWidth / img.naturalHeight;
      const height = Math.min(14, 200 / aspect);
      setPdfW(String(Math.max(1, Math.round(height * aspect * 10) / 10)));
      setPdfH(String(Math.max(1, Math.round(height * 10) / 10)));
      regenerate.current = sample;
      setSource({ name: file.name, url, img, sample });
      setState("ready");
    } catch {
      reject("errorDecode");
    }
  }, [reset]);

  const update = (patch: Partial<StencilParams>) => {
    if (source) gate.current++;
    if (mask || state === "working") regenerate.current = true;
    setParams((p) => ({ ...p, ...patch }));
    setMask(null);
    setMoving(null);
    setBridges([]);
    if (source) setState("ready");
  };

  const run = useCallback(async () => {
    if (!source) {
      fileInputRef.current?.focus();
      return;
    }
    if (state === "working" || workingLock.current) return;
    workingLock.current = true;
    const epoch = ++gate.current;
    regenerate.current = false;
    setMoving(null);
    setErrorKey(null);
    setState("working");
    setProgress(0);
    const wait = (ms = 40) => new Promise((r) => setTimeout(r, ms));
    try {
    let localMask: Mask | null = null;
    let localBridges: Bridge[] = [];
    for (const [key, value] of STAGE_SHARE) {
        setStageKey(key);
        setProgress(value);
        // eslint-disable-next-line no-await-in-loop
        await wait();
        if (epoch !== gate.current) return;
        if (key === "stageThreshold") {
          const m = convert(source.img, params, [centimeters(pdfW), centimeters(pdfH)]);
          localMask = m;
          setMask(m);
          setConvertedAt(pdfW + "/" + pdfH);
          const black = m.data.reduce((n, v) => n + v, 0);

          if (black === 0) {
            setState("empty");
            setStageKey(null);
            return;
          }
        }
        if (key === "stageBridge" && localMask) {
          localBridges = suggestBridges(localMask);
          setBridges(localBridges);

        }
      }
      setState("success");
      setStageKey(null);

    } catch {
      setErrorKey("errorProcess");
      setState("error");
      setStageKey(null);
    } finally {
      workingLock.current = false;
    }
  }, [source, params, state, pdfW, pdfH]);

  useEffect(() => {
    if (!source || state !== "ready" || !regenerate.current) return;
    const timer = setTimeout(run, 140);
    return () => clearTimeout(timer);
  }, [source, state, run]);

  // Draw the preview whenever the mask, bridges or params change after a run.
  useEffect(() => {
    if (sampleOnMount && !source) pick(sampleAsFile(), true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host || !mask || (state !== "success" && state !== "empty")) return;
    const canvas = renderCanvas(mask, bridges, 1, true);
    canvas.style.width = "100%";
    canvas.style.height = "auto";
    canvas.style.display = "block";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", ui.resultTitle);
    host.replaceChildren(canvas);
    return () => { host.replaceChildren(); };
  }, [mask, bridges, state, ui.resultTitle]);

  const toggleBridge = (bid: string) => {
    gate.current++;
    setMoving(null);
    setBridges((bs) => bs.map((b) => (b.id === bid ? { ...b, on: !b.on } : b)));
  };
  const editBridge = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!mask || !canvasHostRef.current) return;
    const rect = canvasHostRef.current.querySelector("canvas")?.getBoundingClientRect();
    if (!rect) return;
    const scale = Math.min(rect.width / mask.width, rect.height / mask.height);
    const x = Math.floor((e.clientX - rect.left - (rect.width - mask.width * scale) / 2) / scale);
    const y = Math.floor((e.clientY - rect.top - (rect.height - mask.height * scale) / 2) / scale);
    const choice = bridgeAt(mask, x, y);
    if (!choice) return;
    const existing = bridges.find((b) => b.id === choice.id);
    if (existing && !moving) return toggleBridge(existing.id);
    gate.current++;
    setBridges((bs) => [...bs.filter((b) => b.id !== moving && b.id !== choice.id), choice]);
    setMoving(null);
  };

  const canExport = !!stats && stats.black > 0 && (params.mode !== "lineArt" || convertedAt === pdfW + "/" + pdfH);
  const validSize = [Number(pdfW), Number(pdfH)].every((n) => Number.isFinite(n) && n >= 1 && n <= 200);

  // Action-handler rejection guard: an unhandled promise rejection keeps the
  // image, the edits and the last preview, shows a visible error and leaves the
  // free conversion button enabled for an in-place retry.
  const guard = (p: unknown) => {
    void Promise.resolve(p).catch(() => {
      setErrorKey("errorProcess");
      setStageKey(null);
      setState("error");
    });
  };

  // One awaited export path: the download starts only after the file is fully
  // written, failures keep the image, the edits and the last preview, and the
  // error is shown in place with a retry that does not rerun the conversion.
  const runExport = useCallback(async (kind: "png" | "svg" | "pdf") => {
    if (!mask || !canExport || exportBusy || exportLock.current || workingLock.current) return;
    if (kind === "pdf" && !validSize) return;
    const epoch = gate.current;
    exportLock.current = true;
    lastExportKind.current = kind;
    setExportErrorKey(null);
    setExportBusy(kind);
    try {
      if (kind === "png") {
        const blob = await new Promise<Blob | null>((resolve) => renderCanvas(mask, bridges).toBlob(resolve, "image/png"));
        if (epoch !== gate.current) return;
        if (!blob) throw Object.assign(new Error("The PNG could not be encoded."), { name: "EncodeError" });
        download(blob, "stencil.png");
      } else if (kind === "svg") {
        const svg = toSvg(mask, bridges);
        if (epoch !== gate.current) return;
        download(new Blob([svg], { type: "image/svg+xml" }), "stencil.svg");
      } else {
        const canvas = renderCanvas(mask, bridges);
        const blob = toPdf(canvas, Number(pdfW) * 10, Number(pdfH) * 10);
        if (epoch !== gate.current) return;
        download(blob, "stencil.pdf");
      }
      setExportBusy(null);
    } catch (err) {
      setExportBusy(null);
      if (epoch !== gate.current) return;
      setExportErrorKey(err && (err as { name?: string }).name === "EncodeError" ? "exportErrorEncode" : "exportErrorUnknown");
    } finally {
      exportLock.current = false;
      // Also on the cancelled path (the gate moved while the file was being
      // written): the export buttons must return to their enabled state.
      setExportBusy(null);
    }
  }, [mask, bridges, canExport, validSize, pdfW, pdfH, exportBusy]);

  const notReady = !source;

  return (
    <section id={id === "tool" ? "tool-controls" : id} className="st-tool" data-capability="stencil-export" data-operation="file-transform" data-state={state === "empty" ? "success" : state}>
  <div className="st-panel" data-capability="stencil-conversion" data-state={state === "empty" ? "success" : state}>
        {/* input ------------------------------------------------------- */}
        <div className="st-input">
          <div
            className={`st-drop${dragOver ? " is-over" : ""}${source ? " has-file" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              guard(pick(e.dataTransfer.files?.[0] ?? null));
            }}
          >
            {source ? (
              <div className="st-file">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={source.url} alt="" className="st-thumb" />
                <span className="st-filename">{source.name}</span>
                <button type="button" className="st-quiet" onClick={reset}>
                  {ui.removeImage}
                </button>
              </div>
            ) : (
              <>
                <p className="st-drop-label">{ui.dropLabel}</p>
                <p className="st-drop-hint">{ui.dropHint}</p>
              </>
            )}
            <label className="st-choose">
              <input
                ref={fileInputRef}
                type="file"
                data-tool-input="image"
                accept="image/png,image/jpeg,image/webp"
                className="st-file-input"
                onChange={(e) => guard(pick(e.target.files?.[0] ?? null))}
              />
              <button
                type="button"
                className="st-choose-btn"
                onClick={(e) => {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }}
              >
                {source ? ui.changeFile : ui.chooseFile}
              </button>
            </label>
          </div>

          <div className="st-quiet-links">
            <button type="button" className="st-linkbtn" onClick={() => guard(pick(sampleAsFile(), true))} data-shipsite-sample="trigger">
              {ui.trySample}
            </button>
            <button
              type="button"
              className="st-linkbtn"
              aria-expanded={moreOpen}
              aria-controls={moreOpen ? `${id}-more` : undefined}
              onClick={() => setMoreOpen((o) => !o)}
            >
              {ui.moreOptions}
            </button>
          </div>

          <p className="st-size-note">{ui.printHint}</p>
          {/* Mode chips are an advanced setting: folded behind "More options" so
              the first screen holds only the input, the start and the threshold. */}
          <div className="st-slider-row">
            <label htmlFor={`${id}-threshold`}>{ui.threshold}</label>
            <input
              id={`${id}-threshold`}
              className="st-slider"
              style={{ "--fill": `${params.threshold}%` } as CSSProperties}
              type="range"
              data-tool-input="threshold"
              min={0}
              max={100}
              value={params.threshold}
              onChange={(e) => update({ threshold: Number(e.target.value) })}
            />
            <output htmlFor={`${id}-threshold`}>{params.threshold}%</output>
          </div>

          {moreOpen && (
            <div id={`${id}-more`} className="st-more-body">
              <div className="st-modes" role="radiogroup" aria-label={ui.toolTitle}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={params.mode === "solid"}
                  className={`st-chip${params.mode === "solid" ? " is-on" : ""}`}
                  onClick={() => update({ mode: "solid" })}
                >
                  {ui.modeSolid}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={params.mode === "lineArt"}
                  className={`st-chip${params.mode === "lineArt" ? " is-on" : ""}`}
                  onClick={() => update({ mode: "lineArt" })}
                >
                  {ui.modeLineArt}
                </button>
              </div>

              <div className="st-slider-row">
                  <label htmlFor={`${id}-line-width`}>{ui.lineWidth}</label>
                  <input
                    id={`${id}-line-width`}
                    className="st-number"
                    type="number"
                    data-tool-input="line-width"
                    min={1}
                    max={20}
                    value={lineWidth}
                    onFocus={() => setMoreOpen(true)}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      update({ mode: "lineArt", lineWidth: Math.max(1, Math.min(20, Math.round(v || 1))) });
                    }}
                  />
                  <span className="st-unit">pt</span>
                </div>

                <div className="st-slider-row">
                  <label htmlFor={`${id}-bridges`}>{ui.bridgeWidth}</label>
                  <input
                    id={`${id}-bridges`}
                    className="st-number"
                    type="number"
                    data-tool-input="bridges"
                    min={1}
                    max={10}
                    value={bridgeWidth}
                    onFocus={() => setMoreOpen(true)}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setBridgeWidth(Math.max(1, Math.min(10, Math.round(v || 1))));
                    }}
                  />
                  <span className="st-unit">pt</span>
                </div>
              </div>
            )}

          <div className="st-actions">
            <button type="button" className="st-primary"
              data-jtbd-action="run"
              disabled={notReady || state === "working"}
              aria-busy={state === "working"}
              onClick={() => guard(run())}
            >
              {state === "working" ? ui.working : notReady ? ui.notReady : ui.ready}
            </button>
          </div>

          {state === "working" && (
            <div className="st-progress">
              <div className="st-stage" aria-live="polite">{stageKey ? ui[stageKey] : ""}</div>
              <div className="st-bar" role="progressbar" aria-label="Processing progress" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
                <div className="st-bar-fill" style={{ width: `${progress}%` }} />
              </div>
            </div>
          )}

          {state === "error" && errorKey && (
            <p className="st-error" role="alert" data-error={errorKey === "errorSize" ? "size" : errorKey === "errorType" ? "type" : errorKey === "errorProcess" ? "process" : "decode"}>
              {errorKey === "errorSize" ? formatMessage(ui.errorSize, { limit: "25 MB" }) : ui[errorKey as "errorType"]}
            </p>
          )}
        </div>

        {/* result ------------------------------------------------------ */}
        {mask && (state === "success" || state === "empty") && (
          <div className="st-result" data-tool-output="stencil" data-shipsite-sample={source?.sample ? "true" : undefined}>
            {state === "empty" ? (
              <div className="st-empty">
                <h3>{ui.resultTitle}</h3>
                <p className="st-mode-line">{params.mode === "lineArt" ? ui.modeLineArt : ui.modeSolid}</p>
                <p role="status">{ui.emptyResult}</p>
                <p className="st-empty-hint">{ui.emptyResultHint}</p>
                <button type="button" className="st-quiet" onClick={reset}>{ui.startOver}</button>
              </div>
            ) : (
              stats && <>
                <div className="st-result-head">
                  <h3>{ui.resultTitle}</h3>
                  <p className="st-mode-line">
                    {params.mode === "lineArt"
                      ? formatMessage(ui.lineArtStats, { n: lineWidth })
                      : formatMessage(ui.solidStats, { n: bridgeWidth })}
                  </p>

                  <p className="st-stats">
                    {formatMessage(ui.cutStats, { black: stats.black, total: stats.total })} · {stats.islands === 0 ? ui.islandsNone : formatMessage(ui.islandsCount, { count: stats.islands })}
                  </p>
                </div>
                <div ref={canvasHostRef} className="st-canvas-host" onClick={editBridge} />
                <div className="st-bridges">
                  <p className="st-bridges-hint" aria-live="polite">{moving ? ui.bridgeTarget : ui.bridgesHint}</p>
                  <div className="st-bridge-list">
                    {bridges.map((b, i) => (
                      <div key={b.id} className="st-bridge-item">
                        <button type="button" className={"st-chip st-bridge" + (b.on ? " is-on" : "")}
                          aria-pressed={b.on} onClick={() => toggleBridge(b.id)}>
                          {ui.bridgeOn} {i + 1}
                        </button>
                        <button type="button" className="st-quiet" aria-pressed={moving === b.id}
                          onClick={() => setMoving(moving === b.id ? null : b.id)}>
                          {moving === b.id ? ui.cancelMove : ui.moveBridge} {i + 1}
                        </button>
                      </div>
                    ))}
                  </div>
                  <button type="button" className="st-quiet" onClick={() => {
                    gate.current++;
                    setBridges(suggestBridges(mask));
                    setMoving(null);
                  }}>{ui.undoBridges}</button>
                  {stats.black === 0 && <p role="status">{ui.emptyResultHint}</p>}
                </div>
                <div className="st-exports">
                  <div className="st-sizes" role="group" aria-label={ui.cutSize}>
                    {/* The whole row is the label: clicking the wording or its
                        unit suffix focuses (and selects) this instance's input. */}
                    <label className="st-size-field" htmlFor={widthInputId}>
                      <span className="st-size-label">{ui.widthCm}</span>
                      <input
                        id={widthInputId}
                        type="number"
                        inputMode="decimal"
                        data-tool-input="pdf-width"
                        min={1}
                        max={200}
                        step="any"
                        value={pdfW}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => setPdfW(e.target.value)}
                        onBlur={() => { if (params.mode === "lineArt" && validSize && convertedAt !== pdfW + "/" + pdfH) update({}); }}
                      />
                    </label>
                    <label className="st-size-field" htmlFor={heightInputId}>
                      <span className="st-size-label">{ui.heightCm}</span>
                      <input
                        id={heightInputId}
                        type="number"
                        inputMode="decimal"
                        data-tool-input="pdf-height"
                        min={1}
                        max={200}
                        step="any"
                        value={pdfH}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => setPdfH(e.target.value)}
                        onBlur={() => { if (params.mode === "lineArt" && validSize && convertedAt !== pdfW + "/" + pdfH) update({}); }}
                      />
                    </label>
                    <span className="st-size-note" role="status">{validSize ? ui.cutSizeNote + " · " + ui.paperNote : ui.invalidSize}</span>
                  </div>
                  <div className="st-export-buttons">
                    <button type="button" className="st-secondary" disabled={!canExport || exportBusy !== null} aria-busy={exportBusy === "png"} onClick={() => guard(runExport("png"))}>{ui.exportPng}</button>
                    <button type="button" className="st-secondary" disabled={!canExport || exportBusy !== null} aria-busy={exportBusy === "svg"} onClick={() => guard(runExport("svg"))}>{ui.exportSvg}</button>
                    <button type="button" className="st-secondary" disabled={!canExport || !validSize || exportBusy !== null} aria-busy={exportBusy === "pdf"} onClick={() => guard(runExport("pdf"))}>{ui.exportPdf}</button>
                  </div>
                  {exportBusy && <p className="st-size-note" role="status">{ui.exportWorking}</p>}
                  {exportErrorKey && (
                    <p className="st-error" role="alert">
                      {exportErrorKey === "exportErrorEncode" ? ui.exportErrorEncode : ui.exportErrorUnknown}{" "}
                      <button type="button" className="st-quiet" onClick={() => guard(runExport(lastExportKind.current))}>{ui.exportRetry}</button>
                    </p>
                  )}
                </div>
                <div className="st-again">
                  <button type="button" className="st-quiet" onClick={reset}>{ui.startOver}</button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
      {source?.sample && <p className="st-sample-note">{ui.sampleLabel} · {ui.sampleSource}</p>}
    </section>
  );
}

/* A sample image drawn in code, packaged as a File so the tool runs its real
   path on it (the same conversion a visitor's own photo takes). */
function sampleAsFile(): File {
  const url = sampleImage();
  const bin = atob(url.split(",")[1]!);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], "sample-stencil.png", { type: "image/png" });
}
