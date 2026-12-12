import React from "react";
import ReactDOM from "react-dom/client";
import "./notch.css";
import { NotchApp } from "./NotchApp";

ReactDOM.createRoot(document.getElementById("notch-root")!).render(
  <React.StrictMode>
    <NotchApp />
  </React.StrictMode>,
);
