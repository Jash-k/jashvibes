'use client';
import { useState } from 'react';
import Link from 'next/link';
/** A single recovery action; optional diagnostic reference is copied separately. */
export default function EmptyState({ title, message, action, errorRef }) {
  const [copied, setCopied] = useState(false);
  return <div className="jv-empty-state" role={errorRef ? 'alert' : undefined}>
    <h2>{title}</h2><p>{message}</p>
    {action.href ? <Link href={action.href}>{action.label}</Link> : <button type="button" onClick={action.onClick}>{action.label}</button>}
    {errorRef ? <p>Reference: <code>{errorRef}</code>{' '}<button type="button" onClick={async () => { try { await navigator.clipboard.writeText(errorRef); setCopied(true); } catch { setCopied(false); } }} aria-label="Copy error reference">{copied ? 'Copied' : 'Copy'}</button></p> : null}
  </div>;
}
