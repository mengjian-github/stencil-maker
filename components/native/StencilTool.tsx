"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_PARAMS,
  applyBridges,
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

export default function StencilTool({ ui, id = "tool" }: { ui: UiStrings; id?: string }) {
  const [source, setSource] = useState<Source | null>(null);
  const [params, setParams] = useState<StencilParams>(DEFAULT_PARAMS);
  const [state, setState] = useState<ToolState>("idle");
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [stageKey, setStageKey] = useState<keyof UiStrings | null>(null);
  const [progress, setProgress] = useState(0);
  const [mask, setMask] = useState<Mask | null>(null);
  const [bridges, setBridges] = useState<Bridge[]>([]);
  const [islands, setIslands] = useState(0);
  const [cutPixels, setCutPixels] = useState({ black: 0, total: 0 });
  const [moreOpen, setMoreOpen] = useState(false);
  const [pdfW, setPdfW] = useState(20);
  const [pdfH, setPdfH] = useState(14);
  const [bridgeWidth, setBridgeWidth] = useState(2);
  const [lineWidth, setLineWidth] = useState(4);
  const [dragOver, setDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const sourceThumbRef = useRef<HTMLImageElement>(null);

  const pick = useCallback(
    (file: File | null, sample = false) => {
      if (!file) return;
      const okType = GOOD_TYPES.includes(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name);
      if (!okType) {
        setErrorKey("errorType");
        setState("error");
        return;
      }
      if (file.size > MAX_BYTES) {
        setErrorKey("errorSize");
        setState("error");
        return;
      }
      const url = URL.createObjectURL(file);
      loadImage(url)
        .then((img) => {
          setErrorKey(null);
          const loaded: Source = { name: file.name, url, img, sample };
          setSource(loaded);
          setState("ready");
          setMask(null);
          setBridges([]);
          const w = img.naturalWidth || 1;
          const h = img.naturalHeight || 1;
          setPdfW(Math.round((w / h) * 14 * 10) / 10);
          setPdfH(14);
          // A sample shows its result straight away: load it, then run.
          if (sample) runRef.current(loaded);
        })
        .catch(() => {
          setErrorKey("errorDecode");
          setState("error");
        });
    },
    [],
  );

  const run = useCallback(async (srcArg?: Source) => {
    const current = srcArg ?? source;
    if (!current) {
      fileInputRef.current?.focus();
      return;
    }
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
        if (key === "stageThreshold") {
          const m = convert(current.img, params);
          localMask = m;
          setMask(m);
          const black = m.data.reduce((n, v) => n + v, 0);
          setCutPixels({ black, total: m.data.length });
          if (black === 0) {
            setState("empty");
            setStageKey(null);
            return;
          }
        }
        if (key === "stageBridge" && localMask) {
          localBridges = suggestBridges(localMask);
          setBridges(localBridges);
          setIslands(countIslands(applyBridges(localMask, localBridges)));
        }
      }
      setState("success");
      setStageKey(null);
      canvasHostRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } catch {
      setErrorKey("errorDecode");
      setState("error");
      setStageKey(null);
    }
  }, [source, params]);

  const runRef = useRef(run);
  runRef.current = run;

  // Draw the preview whenever the mask, bridges or params change after a run.
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host || !mask || (state !== "success" && state !== "empty")) return;
    const canvas = renderCanvas(mask, bridges, 1);
    canvas.style.width = "100%";
    canvas.style.height = "auto";
    canvas.style.display = "block";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", ui.resultTitle);
    host.replaceChildren(canvas);
    return () => host.replaceChildren();
  }, [mask, bridges, state, ui.resultTitle]);

  const toggleBridge = (bid: string) =>
    setBridges((bs) => bs.map((b) => (b.id === bid ? { ...b, on: !b.on } : b)));

  const exportPng = () => {
    if (!mask) return;
    renderCanvas(mask, bridges, 1).toBlob((blob) => blob && download(blob, "stencil.png"), "image/png");
  };
  const exportSvg = () => {
    if (!mask) return;
    const blob = new Blob([toSvg(mask, bridges)], { type: "image/svg+xml" });
    download(blob, "stencil.svg");
  };
  const exportPdf = () => {
    if (!mask) return;
    const canvas = renderCanvas(mask, bridges, 1);
    download(toPdf(canvas, pdfW, pdfH), "stencil.pdf");
  };

  const startOver = () => {
    setSource(null);
    setMask(null);
    setBridges([]);
    setState("idle");
    setErrorKey(null);
    setStageKey(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const notReady = state === "idle" || state === "error";
  const ready = state === "ready" || state === "success";

  return (
    <section id={id} className="st-tool" data-capability="stencil-export" data-operation="file-transform" data-state={state === "empty" ? "success" : state}>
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
              pick(e.dataTransfer.files?.[0] ?? null);
            }}
          >
            {source ? (
              <div className="st-file">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img ref={sourceThumbRef} src={source.url} alt="" className="st-thumb" />
                <span className="st-filename">{source.name}</span>
                <button type="button" className="st-quiet" onClick={startOver}>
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
                onChange={(e) => pick(e.target.files?.[0] ?? null)}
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
            <button type="button" className="st-linkbtn" onClick={() => pick(sampleAsFile(), true)} data-shipsite-sample="trigger">
              {ui.trySample}
            </button>
            <button
              type="button"
              className="st-linkbtn"
              aria-expanded={moreOpen}
              aria-controls={`${id}-more`}
              onClick={() => setMoreOpen((o) => !o)}
            >
              {ui.moreOptions}
            </button>
          </div>

          {/* Mode chips are an advanced setting: folded behind "More options" so
              the first screen holds only the input, the start and the threshold. */}
          <div className="st-slider-row">
            <label htmlFor={`${id}-threshold`}>{ui.threshold}</label>
            <input
              id={`${id}-threshold`}
              className="st-slider"
              type="range"
              data-tool-input="threshold"
              min={0}
              max={100}
              value={params.threshold}
              onChange={(e) => setParams((p) => ({ ...p, threshold: Number(e.target.value) }))}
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
                  onClick={() => setParams((p) => ({ ...p, mode: "solid" }))}
                >
                  {ui.modeSolid}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={params.mode === "lineArt"}
                  className={`st-chip${params.mode === "lineArt" ? " is-on" : ""}`}
                  onClick={() => setParams((p) => ({ ...p, mode: "lineArt" }))}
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
                      setLineWidth(Number.isFinite(v) ? v : 4);
                      setParams((p) => (p.mode === "lineArt" ? p : { ...p, mode: "lineArt" }));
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
                      setBridgeWidth(Number.isFinite(v) ? v : 2);
                    }}
                  />
                  <span className="st-unit">pt</span>
                </div>
              </div>
            )}

          <div className="st-actions">
            <button type="button" className="st-primary"
              data-jtbd-action="run"
              aria-disabled={notReady || state === "working"}
              aria-busy={state === "working"}
              onClick={() => run()}
            >
              {state === "working" ? ui.working : notReady ? ui.notReady : ui.ready}
            </button>
          </div>

          {state === "working" && (
            <div className="st-progress">
              <div className="st-stage" aria-live="polite">{stageKey ? ui[stageKey] : ""}</div>
              <div className="st-bar" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
                <div className="st-bar-fill" style={{ width: `${progress}%` }} />
              </div>
            </div>
          )}

          {state === "error" && errorKey && (
            <p className="st-error" role="alert" data-error={errorKey === "errorSize" ? "size" : errorKey === "errorType" ? "type" : "decode"}>
              {errorKey === "errorSize" ? formatMessage(ui.errorSize, { limit: "25 MB" }) : ui[errorKey as "errorType"]}
            </p>
          )}
        </div>

        {/* result ------------------------------------------------------ */}
        {mask && (state === "success" || state === "empty") && (
          <div className="st-result" data-tool-output="stencil" data-shipsite-sample={source?.sample ? "true" : undefined}>
            {state === "empty" ? (
              <div className="st-empty">
                <p>{ui.emptyResult}</p>
                <p className="st-empty-hint">{ui.emptyResultHint}</p>
              </div>
            ) : (
              <>
                <div className="st-result-head">
                  <h3>{ui.resultTitle}</h3>
                  <p className="st-mode-line">
                    {params.mode === "lineArt"
                      ? formatMessage(ui.lineArtStats, { n: lineWidth })
                      : formatMessage(ui.solidStats, { n: bridgeWidth })}
                  </p>
                  <p className="st-stats">
                    {formatMessage(ui.cutStats, cutPixels)} · {islands === 0 ? ui.islandsNone : formatMessage(ui.islandsCount, { count: islands })}
                  </p>
                </div>
                <div ref={canvasHostRef} className="st-canvas-host" />
                {bridges.length > 0 && (
                  <div className="st-bridges">
                    <p className="st-bridges-hint">{ui.bridgesHint}</p>
                    <div className="st-bridge-list">
                      {bridges.map((b, i) => (
                        <button
                          key={b.id}
                          type="button"
                          className={`st-chip st-bridge${b.on ? " is-on" : ""}`}
                          aria-pressed={b.on}
                          onClick={() => toggleBridge(b.id)}
                        >
                          {`${ui.bridgeOn} ${i + 1}`}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="st-exports">
                  <div className="st-sizes">
                    <label htmlFor={`${id}-w`}>{ui.widthCm}</label>
                    <input id={`${id}-w`} type="number" min={1} max={200} step={0.5} value={pdfW} onChange={(e) => setPdfW(Number(e.target.value) || 1)} />
                    <label htmlFor={`${id}-h`}>{ui.heightCm}</label>
                    <input id={`${id}-h`} type="number" min={1} max={200} step={0.5} value={pdfH} onChange={(e) => setPdfH(Number(e.target.value) || 1)} />
                    <span className="st-size-note">{ui.cutSizeNote} · {ui.paperNote}</span>
                  </div>
                  <div className="st-export-buttons">
                    <button type="button" className="st-secondary" onClick={exportPng}>{ui.exportPng}</button>
                    <button type="button" className="st-secondary" onClick={exportSvg}>{ui.exportSvg}</button>
                    <button type="button" className="st-secondary" onClick={exportPdf}>{ui.exportPdf}</button>
                  </div>
                </div>
                <div className="st-again">
                  <button type="button" className="st-quiet" onClick={startOver}>{ui.startOver}</button>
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
