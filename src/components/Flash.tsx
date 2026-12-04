"use client";
import { useEffect, useState } from "react";

export function Flash({ type, message }: { type: "ok" | "error"; message: string }) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    document.cookie = "fv_flash=; Max-Age=0; path=/";
  }, []);
  if (!shown) return null;
  return (
    <div className={`mb-4 flex items-start justify-between gap-3 rounded-md border px-4 py-2.5 text-sm ${type === "ok" ? "border-green-300 bg-green-50 text-green-900" : "border-red-300 bg-red-50 text-red-900"}`} role={type === "error" ? "alert" : "status"}>
      <span className="whitespace-pre-wrap">{message}</span>
      <button type="button" onClick={() => setShown(false)} className="text-xs opacity-60 hover:opacity-100" aria-label="Dismiss">✕</button>
    </div>
  );
}
