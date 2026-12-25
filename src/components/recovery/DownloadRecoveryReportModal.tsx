'use client';

import React from 'react';
import { BookOpen, FileArchive, FileText, Loader2, Printer, X } from 'lucide-react';
import type { RecoveryReportFormat } from '@/lib/recovery/portfolio-recovery-metrics';

export interface DownloadRecoveryReportModalProps {
  isOpen: boolean;
  selectedFormat: RecoveryReportFormat;
  onSelectFormat: (format: RecoveryReportFormat) => void;
  customerCount: number;
  filterScopeSummary: string;
  isGenerating: boolean;
  progressLabel?: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function DownloadRecoveryReportModal({
  isOpen,
  selectedFormat,
  onSelectFormat,
  customerCount,
  filterScopeSummary,
  isGenerating,
  progressLabel,
  onCancel,
  onConfirm,
}: DownloadRecoveryReportModalProps) {
  if (!isOpen) return null;

  const customerLabel = customerCount === 1 ? 'customer' : 'customers';

  const confirmButtonText =
    selectedFormat === 'manual-duplex'
      ? 'Download Print Package'
      : selectedFormat === 'booklet'
        ? 'Download Booklet'
        : 'Download PDF';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="download-report-modal-title"
    >
      <div
        className="absolute inset-0 bg-slate-900/40 backdrop-blur-xs transition-opacity"
        onClick={isGenerating ? undefined : onCancel}
      />

      <div className="relative w-full max-w-lg bg-white rounded-xl shadow-2xl border border-slate-200 z-10 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-4 bg-[#1A2766] text-white flex items-start justify-between gap-3">
          <div>
            <h2 id="download-report-modal-title" className="text-base font-bold tracking-tight">
              Download Recovery Report
            </h2>
            <p className="text-xs text-blue-100 mt-0.5">
              Choose your preferred report format.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isGenerating}
            className="text-blue-100 hover:text-white p-1 rounded-md transition-colors disabled:opacity-50 cursor-pointer"
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-3.5 overflow-y-auto">
          {/* Summary Info Banner */}
          <div className="rounded-lg bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs text-slate-700 space-y-1">
            <div className="font-semibold text-slate-900">
              {customerCount} {customerLabel} · Up to 15 latest transactions per customer
            </div>
            <div className="text-slate-600">
              Single-page statements · Five-month financial trend included · {filterScopeSummary}
            </div>
          </div>

          {/* Format Option Cards */}
          <div className="grid grid-cols-1 gap-2.5">
            {/* Option 1: Singlet Format */}
            <button
              type="button"
              onClick={() => onSelectFormat('singlet')}
              disabled={isGenerating}
              aria-pressed={selectedFormat === 'singlet'}
              className={`w-full text-left rounded-xl border-2 p-3 transition-all flex items-start gap-3 cursor-pointer ${
                selectedFormat === 'singlet'
                  ? 'border-[#1A2766] bg-blue-50/60 shadow-xs'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              } disabled:opacity-60`}
            >
              <div
                className={`p-2 rounded-lg shrink-0 ${
                  selectedFormat === 'singlet'
                    ? 'bg-[#1A2766] text-white'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                <FileText size={18} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-slate-900">Singlet Format</span>
                  {selectedFormat === 'singlet' && (
                    <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#1A2766] text-white">
                      Selected
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 mt-0.5">
                  A4 Portrait · One customer per page · Single PDF
                </p>
              </div>
            </button>

            {/* Option 2: Booklet — Automatic Duplex */}
            <button
              type="button"
              onClick={() => onSelectFormat('booklet')}
              disabled={isGenerating}
              aria-pressed={selectedFormat === 'booklet'}
              className={`w-full text-left rounded-xl border-2 p-3 transition-all flex items-start gap-3 cursor-pointer ${
                selectedFormat === 'booklet'
                  ? 'border-[#1A2766] bg-blue-50/60 shadow-xs'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              } disabled:opacity-60`}
            >
              <div
                className={`p-2 rounded-lg shrink-0 ${
                  selectedFormat === 'booklet'
                    ? 'bg-[#1A2766] text-white'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                <BookOpen size={18} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-slate-900">
                    Booklet — Automatic Duplex
                  </span>
                  {selectedFormat === 'booklet' && (
                    <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#1A2766] text-white">
                      Selected
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 mt-0.5">
                  A4 Landscape · Double-sided printing · Complete booklet PDF
                </p>
              </div>
            </button>

            {/* Option 3: Booklet — Manual Duplex */}
            <button
              type="button"
              onClick={() => onSelectFormat('manual-duplex')}
              disabled={isGenerating}
              aria-pressed={selectedFormat === 'manual-duplex'}
              className={`w-full text-left rounded-xl border-2 p-3 transition-all flex items-start gap-3 cursor-pointer ${
                selectedFormat === 'manual-duplex'
                  ? 'border-[#1A2766] bg-blue-50/60 shadow-xs'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              } disabled:opacity-60`}
            >
              <div
                className={`p-2 rounded-lg shrink-0 ${
                  selectedFormat === 'manual-duplex'
                    ? 'bg-[#1A2766] text-white'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                <FileArchive size={18} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-slate-900">
                    Booklet — Manual Duplex
                  </span>
                  {selectedFormat === 'manual-duplex' && (
                    <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#1A2766] text-white">
                      Selected
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 mt-0.5">
                  A4 Landscape · Single-sided printers · Two print-ready PDFs
                </p>
              </div>
            </button>
          </div>

          {/* Format-Specific Guidance */}
          {selectedFormat === 'booklet' && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-amber-900">
              <Printer size={15} className="shrink-0 mt-0.5 text-amber-700" />
              <span>
                Print on A4 paper, landscape, double-sided, flip on short edge, at 100% scale. Fold
                through the centre.
              </span>
            </div>
          )}

          {selectedFormat === 'manual-duplex' && (
            <div className="rounded-lg bg-slate-50 border border-slate-200 px-3.5 py-2.5 space-y-2 text-xs text-slate-700">
              <div className="font-semibold text-slate-900">Package includes:</div>
              <ul className="list-disc pl-4 space-y-0.5 text-slate-600">
                <li>Front Sides PDF</li>
                <li>Back Sides PDF</li>
                <li>Printing Instructions PDF</li>
              </ul>
              <div className="pt-1 border-t border-slate-200 text-slate-600 space-y-0.5">
                <div className="font-medium text-slate-800">
                  Designed for single-sided printers. Print both batches in normal page order.
                </div>
                <div>1. Print the first PDF → 2. Reinsert the printed paper stack → 3. Print the second PDF → 4. Fold and staple the booklet.</div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            disabled={isGenerating}
            className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors disabled:opacity-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isGenerating || customerCount === 0}
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-[#1A2766] hover:bg-[#25368a] text-white transition-all shadow-xs disabled:opacity-50 cursor-pointer"
          >
            {isGenerating ? <Loader2 size={14} className="animate-spin" /> : null}
            <span>{isGenerating ? (progressLabel || 'Preparing Recovery Report...') : confirmButtonText}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
