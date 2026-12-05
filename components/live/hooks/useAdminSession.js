'use client';
import { useEffect, useState } from 'react';

/**
 * Owner-only quick-hide controls need the admin session cookie. The probe
 * never throws: visitors simply get isAdmin=false and no hide buttons.
 */
export default function useAdminSession() {
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    let alive = true;
    // A permission probe, not section content: it must never hold the ring open.
    fetch('/api/live/admin/session', { cache: 'no-store', background: true })
      .then((res) => res.json().catch(() => ({})))
      .then((data) => { if (alive) setIsAdmin(Boolean(data.admin)); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  return isAdmin;
}
