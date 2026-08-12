import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    const baseUrl = new URL(import.meta.env.BASE_URL, window.location.href);
    const workerUrl = new URL("sw.js", baseUrl);
    void navigator.serviceWorker
      .register(workerUrl, { scope: baseUrl.pathname })
      .catch((error: unknown) => console.warn("PWAの準備に失敗しました。", error));
  });
}
