/* @refresh reload */
import { render } from "solid-js/web";
import { App } from "./App";
import "./styles.css";

// Pages restore their own scroll positions (after their content is laid out).
if ("scrollRestoration" in history) history.scrollRestoration = "manual";

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");
render(() => <App />, root);
