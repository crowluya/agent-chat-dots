import "./styles.css";
import { initializeAppearance } from "./theme";

if (
  location.protocol === "file:" ||
  new URLSearchParams(location.search).get("prototype") === "1"
) {
  document.documentElement.dataset.colorMode = "light";
  void import("./prototype");
} else {
  initializeAppearance();
  void import("./live");
}
