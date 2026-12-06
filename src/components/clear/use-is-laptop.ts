"use client";

import { useEffect, useState } from "react";

/** True at the laptop breakpoint (Tailwind lg, 1024px and up), where a page swaps its phone layout for the laptop one. */
export function useIsLaptop(): boolean {
  const [laptop, setLaptop] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const update = () => setLaptop(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return laptop;
}
