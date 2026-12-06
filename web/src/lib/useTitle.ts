import { useEffect } from "react";

/** The browser tab's title: "<title> | Etherate", or just "Etherate". */
export function useTitle(title?: string) {
  useEffect(() => {
    document.title = title ? `${title} | Etherate` : "Etherate";
    return () => {
      document.title = "Etherate";
    };
  }, [title]);
}
