"use client";

import { useRef, useState, type MouseEvent, type ReactNode } from "react";

import { getReceiptFileResult, receiptFileUnavailable } from "./receipt-file-response";

// Keep in sync with privateReceiptUrlPrefix in the server-only storage module.
const privateReceiptUrlPrefix = "/api/receipts/files/";

export function ReceiptFileLink({ href, className, children }: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  const [unavailableHref, setUnavailableHref] = useState<string | null>(null);
  const opening = useRef(false);

  async function openFile(event: MouseEvent<HTMLAnchorElement>) {
    const { href: fileHref, origin, pathname } = event.currentTarget;
    if (origin !== window.location.origin || !pathname.startsWith(privateReceiptUrlPrefix)) return;

    event.preventDefault();
    event.stopPropagation();
    if (opening.current) return;
    opening.current = true;
    setUnavailableHref(null);

    // Reserve the tab during the click so the browser can open it after the fetch.
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;

    try {
      const response = await fetch(fileHref, { cache: "no-store", redirect: "error" });
      const result = getReceiptFileResult(response);
      const file = result === receiptFileUnavailable ? null : await response.blob();
      if (!file?.size) {
        tab?.close();
        setUnavailableHref(href);
        return;
      }

      const fileUrl = URL.createObjectURL(file);
      window.setTimeout(() => URL.revokeObjectURL(fileUrl), 60_000);
      if (result === "preview" && tab && !tab.closed) {
        tab.location.replace(fileUrl);
      } else {
        tab?.close();
        const fileLink = document.createElement("a");
        fileLink.href = fileUrl;
        fileLink.target = "_blank";
        fileLink.rel = "noreferrer";
        if (result === "download") fileLink.download = pathname.split("/").at(-1) || "receipt";
        fileLink.click();
      }
    } catch {
      tab?.close();
      setUnavailableHref(href);
    } finally {
      opening.current = false;
    }
  }

  return (
    <>
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className={className}
        onClick={openFile}
        onAuxClick={(event) => {
          if (event.button === 1) void openFile(event);
        }}
      >
        {children}
      </a>
      <span role="status">
        {unavailableHref === href && <span className="ml-2">{receiptFileUnavailable}</span>}
      </span>
    </>
  );
}
