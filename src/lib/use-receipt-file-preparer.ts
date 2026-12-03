"use client";

import { useCallback, useRef, useState } from "react";

import { prepareReceiptFile, receiptNeedsPhotoPreparing } from "@/lib/receipt-upload-prepare";

/**
 * The picker side of the receipt rules (block 7): `prepare(file)` shows "Preparing photo…" while a photo is shrunk and resolves
 * to the file to upload, or null (with `error` set to the friendly message) when it must not be sent. A newer pick cancels
 * the older one's result. "Preparing photo…" shows for photos only.
 */
export function useReceiptFilePreparer() {
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const prepare = useCallback(async (file: File | null): Promise<File | null> => {
    const ticket = ++latest.current;
    setError(null);
    if (!file) {
      setPreparing(false);
      return null;
    }
    // Block 8 (Scout N3): "Preparing photo…" is only for a photo that is being shrunk; a PDF or other file is checked at once.
    setPreparing(receiptNeedsPhotoPreparing(file));
    try {
      const result = await prepareReceiptFile(file);
      if (ticket !== latest.current) return null;
      if (!result.ok) {
        setError(result.message);
        return null;
      }
      return result.file;
    } finally {
      if (ticket === latest.current) setPreparing(false);
    }
  }, []);
  return { preparing, error, prepare };
}
