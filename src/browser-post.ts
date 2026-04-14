/**
 * Browser-based POST for DataDome bypass via Helm daemon.
 *
 * Connects to the Helm daemon (ws://localhost:9876) which controls
 * the user's real Chrome via the Helm extension. No separate browser,
 * no CDP, no profile copying — runs JS in the actual Chrome session.
 *
 * Flow:
 * 1. Connect to helm daemon WebSocket
 * 2. Register as a session
 * 3. Execute JS in the Higgsfield tab: Clerk.getToken() + fetch() POST
 * 4. Return parsed result
 */

const HELM_WS_URL = "ws://localhost:9876";
const REQUEST_TIMEOUT_MS = 60_000;
const KEEPALIVE_INTERVAL_MS = 30_000;

// State
let ws: WebSocket | null = null;
let sessionId: string | null = null;
let registered = false;
let connectionPromise: Promise<void> | null = null;
let keepaliveTimer: ReturnType<typeof setInterval> | null = null;

// Pending requests
const pendingRequests = new Map<string, {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}>();

let reqCounter = 0;
function nextReqId(): string {
  return `hf-${Date.now().toString(36)}-${(++reqCounter).toString(36)}`;
}

let activeTabId: number | undefined;
let browserCommandQueue: Promise<void> = Promise.resolve();

async function withBrowserCommandLock<T>(fn: () => Promise<T>): Promise<T> {
  const previous = browserCommandQueue;
  let release!: () => void;
  browserCommandQueue = new Promise<void>(resolve => {
    release = resolve;
  });

  await previous.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
  }
}

/** Connect to helm daemon and register */
async function ensureConnection(): Promise<void> {
  if (ws && ws.readyState === WebSocket.OPEN && registered) return;
  if (connectionPromise) return connectionPromise;

  connectionPromise = (async () => {
    // Clean up old connection
    if (ws) {
      try { ws.close(); } catch {}
      ws = null;
      registered = false;
    }

    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(HELM_WS_URL);
      ws = socket;

      const connectTimeout = setTimeout(() => {
        reject(new Error("Helm daemon connection timeout. Is helm-daemon running? (systemctl --user status helm-daemon)"));
        try { socket.close(); } catch {}
      }, 10_000);

      socket.onopen = () => {
        sessionId = `higgsfield-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        socket.send(JSON.stringify({
          type: "register",
          sessionId,
          label: "Higgsfield MCP (auto)",
        }));
      };

      socket.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data.toString());

          if (msg.type === "registered") {
            clearTimeout(connectTimeout);
            if (msg.success) {
              registered = true;
              console.error(`[HelmBridge] Connected to helm daemon (session: ${sessionId})`);

              // Start keepalive
              if (keepaliveTimer) clearInterval(keepaliveTimer);
              keepaliveTimer = setInterval(() => {
                if (ws?.readyState === WebSocket.OPEN && sessionId) {
                  ws.send(JSON.stringify({ type: "keepalive", sessionId }));
                }
              }, KEEPALIVE_INTERVAL_MS);

              resolve();
            } else {
              reject(new Error(`Helm registration failed: ${msg.error}`));
            }
            return;
          }

          if (msg.type === "response" && msg.reqId) {
            const pending = pendingRequests.get(msg.reqId);
            if (pending) {
              clearTimeout(pending.timeout);
              pendingRequests.delete(msg.reqId);
              pending.resolve(msg.payload);
            }
            return;
          }

          if (msg.type === "error" && msg.reqId) {
            const pending = pendingRequests.get(msg.reqId);
            if (pending) {
              clearTimeout(pending.timeout);
              pendingRequests.delete(msg.reqId);
              pending.reject(new Error(`${msg.code}: ${msg.message}`));
            }
            return;
          }
        } catch (e) {
          console.error("[HelmBridge] Parse error:", e);
        }
      };

      socket.onclose = () => {
        registered = false;
        if (keepaliveTimer) {
          clearInterval(keepaliveTimer);
          keepaliveTimer = null;
        }
        // Reject all pending requests
        for (const [id, pending] of pendingRequests) {
          clearTimeout(pending.timeout);
          pending.reject(new Error("Helm daemon connection lost"));
        }
        pendingRequests.clear();
      };

      socket.onerror = () => {
        clearTimeout(connectTimeout);
        reject(new Error("Cannot connect to helm daemon at ws://localhost:9876. Run: systemctl --user start helm-daemon"));
      };
    });
  })();

  try {
    await connectionPromise;
  } finally {
    connectionPromise = null;
  }
}

/** Send a command to helm daemon and wait for response */
async function sendCommand(command: string, params: Record<string, unknown> = {}): Promise<unknown> {
  await ensureConnection();

  if (!ws || ws.readyState !== WebSocket.OPEN || !sessionId) {
    throw new Error("Not connected to helm daemon");
  }

  const reqId = nextReqId();

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingRequests.delete(reqId);
      reject(new Error(`Helm command '${command}' timed out (${REQUEST_TIMEOUT_MS / 1000}s)`));
    }, REQUEST_TIMEOUT_MS);

    pendingRequests.set(reqId, { resolve, reject, timeout });

    ws!.send(JSON.stringify({
      type: "command",
      reqId,
      sessionId,
      command,
      params,
    }));
  });
}

/** Navigate to higgsfield.ai in this session's window if not already there */
let higgsTabReady = false;
let higgsTabPromise: Promise<void> | null = null;
async function ensureHiggsTab(): Promise<void> {
  if (higgsTabPromise) return higgsTabPromise;

  higgsTabPromise = (async () => {
  // Reuse an existing Higgsfield tab in this bridge session when possible.
  try {
    const tabsRaw = await sendCommand("get_tabs", {});
    const tabs = Array.isArray(tabsRaw) ? tabsRaw : (tabsRaw as { tabs?: unknown[] })?.tabs ?? [];
    const hfTab = (tabs as Array<{ id: number; url?: string }>).find(t => t.url?.includes("higgsfield.ai"));
    if (hfTab) {
      activeTabId = hfTab.id;
      higgsTabReady = true;
      return;
    }
  } catch {}

  console.error("[HelmBridge] Opening Higgsfield tab...");
  try {
    const newTab = await sendCommand("new_tab", { url: "https://higgsfield.ai/image/nano_banana_2" }) as { tabId?: number };
    if (newTab?.tabId) {
      activeTabId = newTab.tabId;
    }
  } catch {
    // Fall back to navigating the current tab if new_tab is unavailable.
    await sendCommand("navigate", { url: "https://higgsfield.ai/image/nano_banana_2" });
  }

  await new Promise(r => setTimeout(r, 5_000));

  try {
    const urlInfo = await sendCommand("get_url", activeTabId ? { tabId: activeTabId } : {}) as { url?: string };
    if (!urlInfo?.url?.includes("higgsfield.ai")) {
      throw new Error(`Unexpected bridge tab URL: ${urlInfo?.url ?? "unknown"}`);
    }
  } catch (err) {
    higgsTabReady = false;
    throw new Error(`Cannot prepare Higgsfield tab: ${(err as Error).message}`);
  }

  higgsTabReady = true;
  })();

  try {
    await higgsTabPromise;
  } finally {
    higgsTabPromise = null;
  }
}

/** Execute JS in a browser tab via helm */
async function helmExecute(code: string, tabId?: number): Promise<unknown> {
  const result = await sendCommand("execute", { code, tabId: tabId ?? activeTabId });
  return result;
}

/** Get text content of a DOM element */
async function helmGetText(selector: string, tabId?: number): Promise<string> {
  const result = await sendCommand("get_element_text", { selector, tabId: tabId ?? activeTabId }) as { text?: string; error?: string };
  if (result?.error) throw new Error(result.error);
  return result?.text ?? "";
}

async function waitForElementText(selector: string, timeoutMs: number): Promise<string> {
  const attempts = Math.max(1, Math.ceil(timeoutMs / 1000));
  let resultText = "";
  for (let i = 0; i < attempts; i++) {
    await new Promise(r => setTimeout(r, 1_000));
    try {
      resultText = await helmGetText(selector);
    } catch (err) {
      const message = (err as Error).message ?? "";
      if (message.includes("Element not found") || message.includes("No visible") || message.includes("not found")) {
        continue;
      }
      throw err;
    }
    if (resultText && resultText !== "PENDING") {
      return resultText;
    }
  }
  throw new Error(`Timed out waiting for ${selector} after ${Math.ceil(timeoutMs / 1000)}s`);
}

/**
 * Make a POST request to fnf.higgsfield.ai via the user's real Chrome.
 * Gets token from Clerk, makes fetch from higgsfield.ai tab.
 */
export async function browserPost<T = unknown>(path: string, body: unknown): Promise<T> {
  return withBrowserCommandLock(() => browserPostLocked<T>(path, body));
}

async function browserPostLocked<T = unknown>(path: string, body: unknown): Promise<T> {
  const url = `https://fnf.higgsfield.ai${path}`;
  const resultElementId = `_hf_result_${nextReqId().replace(/-/g, "_")}`;
  const resultElementSelector = `#${resultElementId}`;
  const urlLiteral = JSON.stringify(url);
  const bodyLiteral = JSON.stringify(JSON.stringify(body));
  const idLiteral = JSON.stringify(resultElementId);

  // Write result to DOM element, then read it (avoids async/Promise serialization issues)
  const code = [
    "(()=>{",
    `const resultId=${idLiteral};`,
    "let d=document.getElementById(resultId);",
    "if(!d){d=document.createElement('pre');d.id=resultId;d.style.cssText='position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;z-index:-1;overflow:hidden';document.body.appendChild(d)}",
    "d.textContent='PENDING';",
    `window.Clerk.session.getToken().then(t=>{`,
    `return fetch(${urlLiteral},{method:'POST',headers:{'Authorization':'Bearer '+t,'Content-Type':'application/json'},credentials:'include',body:${bodyLiteral}})`,
    `}).then(r=>r.text().then(t=>({status:r.status,body:t})))`,
    `.then(r=>{document.getElementById(resultId).textContent=JSON.stringify(r)})`,
    `.catch(e=>{document.getElementById(resultId).textContent=JSON.stringify({status:0,body:'',error:String(e)})});`,
    "})();",
    "void(0);",
  ].join("");

  // Ensure we have a higgsfield.ai tab in this session
  await ensureHiggsTab();
  console.error(`[HelmBridge] Executing POST to ${path}`);

  // 1. Inject the fetch code
  await helmExecute(code);

  // 2. Poll for result (fetch is async, takes a moment)
  const resultText = await waitForElementText(resultElementSelector, 30_000);

  console.error(`[HelmBridge] Result: ${resultText.slice(0, 120)}...`);

  let result: { status: number; body: string; error?: string };
  try {
    result = JSON.parse(resultText);
  } catch {
    throw new Error(`[HelmBridge] Cannot parse result: ${resultText.slice(0, 300)}`);
  }

  if (result.error) {
    if (result.error.includes("Clerk") || result.error.includes("Cannot read")) {
      throw new Error("[HelmBridge] Not logged in to Higgsfield. Please log in at higgsfield.ai");
    }
    throw new Error(`[HelmBridge] JS error: ${result.error}`);
  }

  if (result.status >= 400) {
    let detail: string;
    try {
      const json = JSON.parse(result.body);
      detail = typeof json.detail === "string" ? json.detail : JSON.stringify(json.detail ?? json);
    } catch {
      detail = result.body.slice(0, 500);
    }
    throw new Error(`[HelmBridge][${result.status}] ${detail}`);
  }

  try {
    return JSON.parse(result.body) as T;
  } catch {
    throw new Error(`[HelmBridge] Invalid JSON response: ${result.body.slice(0, 300)}`);
  }
}

export async function getBrowserToken(): Promise<string> {
  return withBrowserCommandLock(getBrowserTokenLocked);
}

async function getBrowserTokenLocked(): Promise<string> {
  await ensureHiggsTab();

  const tokenElementId = `_hf_token_${nextReqId().replace(/-/g, "_")}`;
  const tokenElementSelector = `#${tokenElementId}`;
  const tokenIdLiteral = JSON.stringify(tokenElementId);

  const code = [
    "(()=>{",
    `const tokenId=${tokenIdLiteral};`,
    "let d=document.getElementById(tokenId);",
    "if(!d){d=document.createElement('pre');d.id=tokenId;d.style.cssText='position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;z-index:-1;overflow:hidden';document.body.appendChild(d)}",
    "d.textContent='PENDING';",
    "if(!window.Clerk?.session?.getToken){d.textContent='ERROR: Clerk session not available';void(0);}",
    "else{",
    "window.Clerk.session.getToken()",
    ".then(t=>{d.textContent=t||'ERROR: Empty token'})",
    ".catch(e=>{d.textContent='ERROR: '+String(e)})",
    "}",
    "})();",
    "void(0);",
  ].join("");

  console.error("[HelmBridge] Requesting fresh Clerk token from browser session");
  await helmExecute(code);
  const resultText = await waitForElementText(tokenElementSelector, 15_000);

  if (resultText.startsWith("ERROR:")) {
    throw new Error(resultText.slice("ERROR:".length).trim());
  }
  if (!resultText.startsWith("eyJ")) {
    throw new Error(`Unexpected token response: ${resultText.slice(0, 120)}`);
  }

  return resultText;
}

/**
 * Check if a response looks like a DataDome block.
 */
export function isDataDomeBlock(status: number, body: string): boolean {
  return status === 403 && (body.includes("captcha-delivery.com") || body.includes("Please enable JS"));
}

/**
 * Check browser bridge status.
 */
export async function getBrowserStatus(): Promise<string> {
  try {
    await ensureConnection();
    const tabsRaw = await sendCommand("get_tabs", {});
    const tabs = Array.isArray(tabsRaw) ? tabsRaw : (tabsRaw as { tabs?: unknown[] })?.tabs ?? [];
    const hfTab = (tabs as Array<{ id: number; url?: string }>).find(t => t.url?.includes("higgsfield.ai"));
    if (hfTab) {
      return `Helm daemon connected ✓, Higgsfield tab found (tabId: ${hfTab.id})`;
    }
    return `Helm daemon connected ✓ (${(tabs as unknown[]).length} tabs), no higgsfield.ai tab found. Please open https://higgsfield.ai`;
  } catch (e) {
    return `Helm daemon not available: ${(e as Error).message}`;
  }
}

/**
 * Disconnect from helm daemon.
 */
export async function closeBrowser(): Promise<void> {
  if (keepaliveTimer) {
    clearInterval(keepaliveTimer);
    keepaliveTimer = null;
  }
  if (ws && sessionId) {
    try {
      ws.send(JSON.stringify({ type: "unregister", sessionId }));
    } catch {}
  }
  if (ws) {
    try { ws.close(); } catch {}
    ws = null;
    registered = false;
    sessionId = null;
  }
}
