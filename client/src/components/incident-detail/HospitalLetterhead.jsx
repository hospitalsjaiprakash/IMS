import { useState, useRef, useEffect } from 'react';
import { Maximize2, ZoomIn, FileText } from 'lucide-react';
import { formatDate } from '../../utils/helpers';
import { formatCcDisplay } from './CcEmployeePicker';

// Exact ISO 216 A4 portrait dimensions at 96 DPI (210mm x 297mm, aspect ratio 1 : 1.4142)
const A4_WIDTH_PX = 794;
const A4_HEIGHT_PX = 1123;
const CANVAS_HORIZONTAL_PADDING = 40;
const PAGE_BREAK_TOLERANCE_PX = 8;

/**
 * Authentic JPHRC Official ISO A4 (210mm x 297mm) Hospital Letterhead canvas shared by
 * AdminLetterTemplatesPage (split-pane live preview), LetterDraftingModal (live preview),
 * and LettersCard (dossier viewer). Renders at fixed 794px width with proportional CSS
 * scaling so typography, margins, header spacing, and line breaks match exported PDFs 1:1.
 */
export default function HospitalLetterhead({
  refNumber,
  letterDate,
  recipientName,
  recipientEmpNo,
  recipientDepartment,
  recipientDesignation,
  subject,
  salutation = 'Dear Staff,',
  bodyContent,
  contextBanner,
  penaltyAmount,
  penaltyAmountWords,
  status = 'draft',
  draftedByName,
  approvedByName,
  approvedAt,
  ccList = [],
  qrCodeUrl,
  verifyUrl,
  maxDeskHeightClass = 'max-h-[76vh]',
  fillHeight = false,
  toolbarLeft = null,
}) {
  const viewportRef = useRef(null);
  const sheetRef = useRef(null);

  const [zoomMode, setZoomMode] = useState('fit'); // 'fit' | '100'
  const [fitScale, setFitScale] = useState(1);
  const [sheetHeight, setSheetHeight] = useState(A4_HEIGHT_PX);

  const isApproved = ['approved', 'dispatched'].includes(status);
  const formattedSalutation = salutation ? `${salutation.replace(/,+$/, '')},` : 'Dear Staff,';
  const paragraphs = (bodyContent || 'No letter content written yet.').split(/\n\s*\n/);
  const normalizedCcList = (Array.isArray(ccList) ? ccList : [])
    .map(formatCcDisplay)
    .filter(Boolean);

  // Dynamically compute proportional fit-to-pane scale from the scrollable canvas width
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return undefined;

    const updateFitScale = () => {
      const available = el.clientWidth - CANVAS_HORIZONTAL_PADDING;
      if (available <= 0) return;
      const nextScale = Math.max(0.35, Math.min(1, available / A4_WIDTH_PX));
      setFitScale((prev) => (Math.abs(prev - nextScale) > 0.005 ? nextScale : prev));
    };

    updateFitScale();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateFitScale);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateFitScale);
    return () => window.removeEventListener('resize', updateFitScale);
  }, []);

  // Measure the true unscaled A4 sheet height for accurate layout sizing & 297mm page breaks
  useEffect(() => {
    const el = sheetRef.current;
    if (!el) return undefined;

    const updateSheetHeight = () => {
      const measured = Math.max(A4_HEIGHT_PX, Math.ceil(el.scrollHeight));
      setSheetHeight((prev) => (Math.abs(prev - measured) > 2 ? measured : prev));
    };

    updateSheetHeight();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateSheetHeight);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, [bodyContent, subject, salutation, penaltyAmount, normalizedCcList.length, contextBanner]);

  const activeScale = zoomMode === '100' ? 1 : fitScale;
  const pageCount = Math.max(1, Math.ceil((sheetHeight - PAGE_BREAK_TOLERANCE_PX) / A4_HEIGHT_PX));
  const scaledWidth = Math.round(A4_WIDTH_PX * activeScale);
  const scaledHeight = Math.round(sheetHeight * activeScale);
  const fitPercent = Math.round(fitScale * 100);

  return (
    <div
      className={
        fillHeight
          ? 'flex flex-col h-full min-h-0 bg-slate-200/75'
          : 'flex flex-col rounded-xl overflow-hidden border border-slate-300 shadow-inner bg-slate-200/75'
      }
    >
      {/* Unified A4 Preview Toolbar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-slate-100 border-b border-slate-200">
        <div className="flex items-center gap-2 min-w-0">
          {toolbarLeft || (
            <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
              <FileText size={13} className="text-indigo-600" />
              Official A4 Letterhead Preview
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[10px] font-semibold text-slate-500">
            ISO A4 · 210 × 297 mm
          </span>
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold border ${
              pageCount > 1
                ? 'bg-amber-50 text-amber-800 border-amber-300'
                : 'bg-white text-slate-600 border-slate-200'
            }`}
            title={
              pageCount > 1
                ? `Content spans ${pageCount} A4 pages (dashed 297mm page boundary guides shown)`
                : 'Fits cleanly on 1 A4 page'
            }
          >
            {pageCount} {pageCount === 1 ? 'Page' : 'Pages'}
          </span>

          <div className="flex items-center bg-white p-0.5 rounded-lg border border-slate-200 text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => setZoomMode('fit')}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md transition-colors ${
                zoomMode === 'fit'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
              title="Proportionally fit full A4 width to preview pane"
            >
              <Maximize2 size={11} />
              Fit ({fitPercent}%)
            </button>
            <button
              type="button"
              onClick={() => setZoomMode('100')}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md transition-colors ${
                zoomMode === '100'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
              title="View at true 100% A4 scale (794px width)"
            >
              <ZoomIn size={11} />
              100% A4
            </button>
          </div>
        </div>
      </div>

      {/* Scrollable Neutral Desk Canvas */}
      <div
        ref={viewportRef}
        className={
          fillHeight
            ? 'flex-1 min-h-0 overflow-auto p-5 bg-slate-300/75'
            : `${maxDeskHeightClass} overflow-auto p-5 bg-slate-300/75`
        }
      >
        {/* Scaled Layout Sizer Box (matches visual scaled footprint with zero dead scroll space) */}
        <div
          className="relative mx-auto"
          style={{
            width: `${scaledWidth}px`,
            height: `${scaledHeight}px`,
          }}
        >
          {/* Fixed True ISO A4 Sheet (794px x min 1123px — never shrinks or reflows inner layout) */}
          <div
            ref={sheetRef}
            style={{
              width: `${A4_WIDTH_PX}px`,
              minHeight: `${A4_HEIGHT_PX}px`,
              transform: `scale(${activeScale})`,
              transformOrigin: 'top left',
              fontFamily: "'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
            }}
            className="bg-white text-slate-800 shadow-[0_10px_32px_rgba(15,23,42,0.22),0_2px_6px_rgba(15,23,42,0.10)] border border-slate-300 relative flex flex-col justify-between select-text overflow-hidden"
          >
            {/* Central Watermark (Pinned to Page 1 Center: 125mm x 125mm at 7% opacity) */}
            <div
              style={{ top: `${Math.round(A4_HEIGHT_PX / 2)}px` }}
              className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none z-0"
            >
              <img
                src="/letterhead/jph-round-watermark.png"
                alt="JPH Watermark"
                className="w-[472px] h-[472px] opacity-[0.07] object-contain select-none"
              />
            </div>

            {/* DRAFT Watermark Overlay */}
            {!isApproved && (
              <div
                style={{ top: `${Math.round(A4_HEIGHT_PX / 2)}px` }}
                className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none z-0"
              >
                <span className="text-[50pt] font-black text-rose-500/[0.08] uppercase tracking-[8px] -rotate-45 select-none whitespace-nowrap block">
                  DRAFT — FOR REVIEW
                </span>
              </div>
            )}

            {/* 297mm Page Boundary Guides when content exceeds 1 A4 page */}
            {pageCount > 1 &&
              Array.from({ length: pageCount - 1 }, (_, i) => {
                const pageNum = i + 1;
                return (
                  <div
                    key={pageNum}
                    style={{ top: `${pageNum * A4_HEIGHT_PX}px` }}
                    className="absolute inset-x-0 z-20 pointer-events-none flex items-center"
                  >
                    <div className="w-full border-t-2 border-dashed border-amber-500/80" />
                    <span className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-300 text-[10px] font-bold text-amber-800 shadow-xs whitespace-nowrap">
                      Page {pageNum} End (297mm) · Page {pageNum + 1} Start
                    </span>
                  </div>
                );
              })}

            {/* Top Official Letterhead Header (1:1 parity with Puppeteer getHeaderTemplate) */}
            <div className="relative z-10 bg-white">
              <div className="relative w-full h-[12px] bg-[#146537] overflow-hidden">
                <div className="absolute top-0 left-0 w-[38px] h-full bg-[#8DC63F] -skew-x-[35deg] -ml-[10px]" />
                <div className="absolute top-0 left-[32px] w-[5px] h-full bg-white -skew-x-[35deg]" />
              </div>

              <div className="px-[68px] pt-[8px] pb-[8px] flex items-center justify-between border-b border-slate-200 bg-white">
                <div className="flex flex-col justify-center shrink-0">
                  <img
                    src="/letterhead/jph-header-logo.png"
                    alt="Jaiprakash Hospital"
                    className="h-[38px] w-auto object-contain object-left"
                  />
                  <div className="text-[9.5px] font-semibold text-slate-700 mt-[3px] tracking-[0.2px]">
                    Doc. No.: JPHRC/GNR/FRM/004A
                  </div>
                </div>

                <div className="flex items-center justify-end gap-[10px] shrink-0">
                  <div className="w-[1.5px] h-[56px] bg-slate-400 shrink-0" />
                  <div className="text-[9px] leading-[1.38] text-slate-800 whitespace-nowrap">
                    <div>
                      <span className="text-[#146537] font-bold">📍 Main Hospital :</span> Dayanand Nagar, Rourkela-769004, Odisha
                    </div>
                    <div>
                      <span className="text-[#146537] font-bold">📞 Helpline No. :</span> 9779 109 109
                    </div>
                    <div>✉️ info@jaiprakashhospitals.com</div>
                    <div>🌐 www.jaiprakashhospitals.com</div>
                    <div className="font-bold text-slate-900 mt-[1px]">
                      CIN : U85120OR2008PTC029111
                    </div>
                  </div>
                  <div className="shrink-0 pl-[2px] flex items-center">
                    <img
                      src="/letterhead/nabh-logo.png"
                      alt="NABH Accredited"
                      className="h-[58px] w-[58px] object-contain shrink-0 block"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Printable Letter Body (Exact 18mm = 68px horizontal margins & PDF typography) */}
            <div className="relative z-10 px-[68px] pt-[18px] pb-[22px] flex-1 flex flex-col justify-between text-[10pt] text-slate-800 leading-[1.55]">
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b-[1.5px] border-slate-200 pb-[5px] text-[10pt] font-semibold text-slate-900">
                  <div>
                    Ref No: <span className="font-mono text-slate-900 font-bold">{refNumber || 'JPHRC/IMC/PENDING'}</span>
                  </div>
                  <div>
                    Date: <span className="text-slate-900">{formatDate(letterDate)}</span>
                  </div>
                </div>

                <div className="bg-[#f8fafc] border-l-[3.5px] border-[#146537] px-[12px] py-[7px] rounded text-[9.5pt] leading-[1.45] text-slate-800 space-y-0.5">
                  <p className="font-bold text-slate-900 text-[9.5pt]">To,</p>
                  <p className="font-bold text-[10.2pt] text-[#146537]">
                    {recipientName || '[Employee Name]'}
                  </p>
                  {recipientEmpNo && (
                    <p className="text-slate-600 font-medium text-[9pt]">
                      Emp. ID: <span className="font-mono text-slate-800">{recipientEmpNo}</span>
                    </p>
                  )}
                  <p className="text-slate-600 text-[9pt]">
                    Department: <span className="font-semibold text-slate-800">{recipientDepartment || '[Department]'}</span>
                    {recipientDesignation && (
                      <span> • Designation: <span className="font-semibold text-slate-800">{recipientDesignation}</span></span>
                    )}
                  </p>
                </div>

                <div className="font-bold text-slate-900 text-[10.2pt]">
                  Subject: <u className="underline decoration-[#146537] underline-offset-[3px]">{subject || '[Subject line pending]'}</u>
                </div>

                {contextBanner && (
                  <div className="text-[9pt] bg-amber-50 border border-amber-200 rounded p-2 text-amber-900">
                    {contextBanner}
                  </div>
                )}

                <div className="font-semibold text-slate-800 text-[10pt]">
                  {formattedSalutation}
                </div>

                <div className="space-y-2 text-[10pt] leading-[1.55] text-justify text-slate-800">
                  {paragraphs.map((p, idx) => (
                    <p key={idx} className="whitespace-pre-line">
                      {p}
                    </p>
                  ))}
                </div>

                {penaltyAmount && (
                  <div className="my-3 bg-[#fff1f2] border-[1.5px] border-[#fecdd3] border-l-4 border-l-[#e11d48] px-[12px] py-[8px] rounded-md text-[9.5pt] text-[#9f1239]">
                    <div className="font-bold">
                      Monetary Penalty Ordered: ₹{Number(penaltyAmount).toLocaleString('en-IN')} {penaltyAmountWords ? `(${penaltyAmountWords})` : ''}
                    </div>
                    <div className="text-[8pt] text-[#4c0519] mt-0.5">
                      Recovery shall be processed through Accounts / Payroll as per hospital disciplinary regulations.
                    </div>
                  </div>
                )}
              </div>

              <div className="mt-5 pt-2 space-y-3.5">
                <div className="border-t border-slate-300 pt-2 space-y-0.5">
                  <div className="font-bold text-slate-900 text-[9.5pt]">By Order of,</div>
                  <div className="font-semibold text-slate-700 text-[9pt]">Incident Management Committee &amp; Executive Management</div>
                  <div className="text-[8.5pt] text-slate-500">Jaiprakash Hospital and Research Centre Pvt. Ltd.</div>

                  {draftedByName && (
                    <div className="text-[8pt] text-slate-600 mt-1 leading-[1.35]">
                      <div>Drafted by: <strong className="text-slate-800">{draftedByName}</strong></div>
                      {approvedByName && (
                        <div>Approved by: <strong className="text-slate-800">{approvedByName}</strong></div>
                      )}
                    </div>
                  )}

                  {isApproved ? (
                    <div className="inline-block mt-1.5 bg-[#f0fdf4] border border-[#86efac] text-[#166534] px-2 py-[3px] rounded text-[7.5pt] font-semibold">
                      ✓ Digitally verified and approved via IMS on {formatDate(approvedAt || letterDate)} • Ref: {refNumber}
                    </div>
                  ) : (
                    <div className="inline-block mt-1.5 bg-amber-50 border border-amber-300 text-amber-800 px-2 py-[3px] rounded text-[7.5pt] font-semibold">
                      ⏳ Draft Directive — Pending Executive Management Approval
                    </div>
                  )}
                </div>

                {(normalizedCcList.length > 0 || qrCodeUrl) && (
                  <div className="pt-2.5 border-t border-dashed border-slate-200 flex items-end justify-between gap-4 text-[8.5pt]">
                    <div className="flex-1 space-y-1 text-slate-600">
                      {normalizedCcList.length > 0 && (
                        <>
                          <div className="font-bold text-slate-700 uppercase tracking-wider text-[8pt]">
                            Copy Communicated for Information &amp; Record To:
                          </div>
                          <ol className="list-decimal list-inside space-y-0.5 text-slate-600 text-[8pt]">
                            {normalizedCcList.map((entry, i) => (
                              <li key={i}>{entry}</li>
                            ))}
                          </ol>
                        </>
                      )}
                    </div>

                    {qrCodeUrl && (
                      <div className="shrink-0 text-center w-28">
                        <a
                          href={verifyUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-block group transition-transform hover:scale-105"
                          title="Click to open Incident Dossier in IMS"
                        >
                          <img
                            src={qrCodeUrl}
                            alt="IMS QR Verification"
                            className="w-[96px] h-[96px] mx-auto border border-slate-300 rounded-md p-1 bg-white shadow-xs group-hover:border-[#146537] group-hover:shadow-md transition-all cursor-pointer"
                          />
                        </a>
                        <div className="text-[7pt] text-slate-500 mt-1 leading-tight">
                          Scan or click to verify authentic incident dossier
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Letterhead Footer (1:1 parity with Puppeteer getFooterTemplate) */}
            <div className="relative z-10 bg-white border-t border-slate-200 mt-auto">
              <div className="px-[68px] py-[6px] text-[9px] leading-[1.35] text-slate-700 space-y-0.5">
                <div className="flex items-center gap-[10px] whitespace-nowrap">
                  <span>📍 <strong>City Centre,</strong> Ambedkar Chowk, Uditnagar, Rourkela-769012</span>
                  <span>📞 : 7606000999 / 7682860043</span>
                  <span>✉️ : citycentre@jaiprakashhospitals.com</span>
                </div>
                <div className="flex items-center gap-[10px] whitespace-nowrap">
                  <span>📍 <strong>City Centre,</strong> Main Road, Rajgangpur-770017</span>
                  <span>📞 : 9078884831 / 9078884832</span>
                  <span>✉️ : citycentre.rgp@jaiprakashhospitals.com</span>
                </div>
                <div className="flex justify-between items-center pt-[2px] mt-[2px] border-t border-dotted border-slate-300 text-[9.5px] font-semibold text-slate-500">
                  <span>Ref: {refNumber || 'JPHRC/IMC/PENDING'}</span>
                  <span>Page 1 of {pageCount} • Official Form: JPHRC/GNR/FRM/004A</span>
                </div>
              </div>

              <div className="relative w-full h-[11px] bg-[#146537] overflow-hidden">
                <div className="absolute top-0 left-0 w-[34px] h-full bg-[#8DC63F] -skew-x-[35deg] -ml-[10px]" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
