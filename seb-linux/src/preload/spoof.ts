import { webFrame } from "electron";
import { buildWindowsSpoofScript } from "../shared/windowsSpoof";

// Execute in the exam page's main world before page scripts run so client-side
// OS checks (navigator.platform / navigator.userAgentData) detect Windows.
void webFrame.executeJavaScript(buildWindowsSpoofScript()).catch(() => {});
