import React from "react";
import { createRoot } from "react-dom/client";
import { ChatGptFramesApp } from "./App";
import "./frames.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ChatGptFramesApp />
  </React.StrictMode>
);
