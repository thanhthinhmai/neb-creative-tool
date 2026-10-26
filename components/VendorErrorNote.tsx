'use client';

import { classifyVendorError, vendorOf } from '@/lib/domain/vendorErrors';

/**
 * A failed shot's error, said plainly: what kind of failure, at which
 * provider, what to do — with the provider's own message one click away.
 */
export function VendorErrorNote({ error, className = '' }: { error: string; className?: string }) {
  const info = classifyVendorError(error);
  const vendor = vendorOf(error);
  const tone = info.code === 'quota' || info.code === 'auth' ? 'border-warn-line bg-warn-soft text-warn' : 'border-danger-line bg-danger-soft text-danger';
  return (
    <div className={`rounded-control border px-3 py-2 text-secondary ${tone} ${className}`}>
      <p className="font-semibold">
        {info.label}
        {vendor && info.code !== 'cancelled' ? ` (${vendor})` : ''}
      </p>
      <p className="opacity-90">{info.hint}</p>
      <details className="group mt-1">
        <summary className="cursor-pointer list-none text-caption font-medium opacity-80 hover:opacity-100 [&::-webkit-details-marker]:hidden">
          <span className="group-open:hidden">Show the provider&apos;s message</span>
          <span className="hidden group-open:inline">Hide the provider&apos;s message</span>
        </summary>
        <p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-white/60 px-2 py-1.5 font-mono text-caption opacity-90">{error}</p>
      </details>
    </div>
  );
}
