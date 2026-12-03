import https from "https";
import http, { type IncomingHttpHeaders } from "http";
import os from "os";

export interface SebServerClientOptions {
  institution?: string;
  sebVersion?: string;
  osName?: string;
  userAgent?: string | null;
  machineName?: string;
  clientUserId?: string;
  examId?: string;
  clientName?: string;
  clientSecret?: string;
  discoveryEndpoint?: string;
  pingInterval?: number;
  browserExamKey?: string;
  configKey?: string;
}

interface HttpResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
  bodyBuffer: Buffer;
}

interface FetchOptions {
  method?: string;
  contentType?: string;
  headers?: Record<string, string>;
  body?: string;
}

interface ApiEndpoint {
  name?: string;
  location?: string;
}

interface DiscoveryResponse {
  "api-versions"?: Array<{ name?: string; endpoints?: ApiEndpoint[] }>;
  api_versions?: Array<{ name?: string; endpoints?: ApiEndpoint[] }>;
}

export interface ServerInstruction {
  instruction?: string;
  attributes?: Record<string, unknown>;
}

export interface SebExamRecord {
  examId?: string | number;
  url?: string;
  startURL?: string;
  startUrl?: string;
  [key: string]: unknown;
}

export type ServerResult<T = object> =
  | ({ success: true } & T)
  | { success: false; error: string; body?: string };

export class SebServerClient {
  serverUrl: string;
  institution: string;
  sebVersion: string;
  osName: string;
  userAgent: string | null;
  machineName: string;
  clientUserId: string;
  examId: string;
  oauthClientName: string;
  oauthClientSecret: string;
  discoveryEndpoint: string;
  pingInterval: number;
  browserExamKey: string;
  configKey: string;
  connectionToken: string | null = null;
  oauth2Token: string | null = null;
  api: DiscoveryResponse | null = null;
  appSignatureKeySalt: string | null = null;
  serverBrowserExamKey: string | null = null;
  endpoints: Record<string, ApiEndpoint> = {};
  pingNumber = 0;

  constructor(serverUrl: string, options: SebServerClientOptions = {}) {
    this.serverUrl = serverUrl.replace(/\/$/, "");
    this.institution = options.institution || "";
    this.sebVersion = options.sebVersion || "0.1.0-linux";
    this.osName = options.osName || os.platform() + " " + os.release();
    this.userAgent = options.userAgent || null;
    this.machineName = options.machineName || os.hostname();
    this.clientUserId = options.clientUserId || safeUserName();
    this.examId = options.examId || "";
    this.oauthClientName = options.clientName || "";
    this.oauthClientSecret = options.clientSecret || "";
    this.discoveryEndpoint = options.discoveryEndpoint || "/exam-api/discovery";
    this.pingInterval = options.pingInterval || 1000;
    this.browserExamKey = options.browserExamKey || "";
    this.configKey = options.configKey || "";
  }

  async fetch(url: string, opts: FetchOptions = {}): Promise<HttpResponse> {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const mod = u.protocol === "https:" ? https : http;
      const headers: Record<string, string | number> = {
        "Content-Type": opts.contentType || "application/x-www-form-urlencoded",
        Accept: "application/json, */*",
        ...(this.userAgent ? { "User-Agent": this.userAgent } : {}),
        ...opts.headers,
      };

      if (opts.body) {
        headers["Content-Length"] = Buffer.byteLength(opts.body);
      }

      const req = mod.request(
        {
          hostname: u.hostname,
          port: u.port || (u.protocol === "https:" ? 443 : 80),
          path: u.pathname + u.search,
          method: opts.method || "GET",
          headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
          res.on("end", () => {
            const bodyBuffer = Buffer.concat(chunks);
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: bodyBuffer.toString("utf8"),
              bodyBuffer,
            });
          });
        },
      );

      req.on("error", reject);
      req.setTimeout(30000, () => {
        req.destroy();
        reject(new Error("Request timeout"));
      });

      if (opts.body) req.write(opts.body);
      req.end();
    });
  }

  resolveUrl(pathOrUrl: string): string {
    return new URL(pathOrUrl, this.serverUrl + "/").toString();
  }

  getEndpoint(name: string): string | null {
    return this.endpoints[name]?.location || null;
  }

  private headerString(headers: IncomingHttpHeaders, key: string): string | null {
    const val = headers[key];
    if (Array.isArray(val)) return val[0] ?? null;
    return typeof val === "string" ? val : null;
  }

  async connect(): Promise<ServerResult> {
    try {
      const res = await this.fetch(this.resolveUrl(this.discoveryEndpoint));
      if (res.status >= 400) {
        return { success: false, error: `API discovery failed: ${res.status}` };
      }

      try {
        this.api = JSON.parse(res.body) as DiscoveryResponse;
      } catch {
        return { success: false, error: "Failed to parse API response" };
      }

      const apiVersions = this.api["api-versions"] || this.api.api_versions || [];
      const version = apiVersions.find((entry) => entry.name === "v1") || apiVersions[0];
      if (!version || !Array.isArray(version.endpoints)) {
        return { success: false, error: "Exam API discovery response is missing endpoints" };
      }

      this.endpoints = {};
      for (const endpoint of version.endpoints) {
        if (endpoint?.name) {
          this.endpoints[endpoint.name] = endpoint;
        }
      }

      if (!this.getEndpoint("access-token-endpoint") || !this.getEndpoint("seb-handshake-endpoint")) {
        return { success: false, error: "Exam API discovery is missing required endpoints" };
      }

      return { success: true };
    } catch (e) {
      return { success: false, error: (e as Error).message };
    }
  }

  async authorize(): Promise<ServerResult> {
    if (!this.oauthClientName || !this.oauthClientSecret) {
      return { success: false, error: "Missing SEB Server client credentials" };
    }

    const endpoint = this.getEndpoint("access-token-endpoint");
    if (!endpoint) {
      return { success: false, error: "Missing access token endpoint" };
    }

    const authorization = Buffer.from(
      `${this.oauthClientName}:${this.oauthClientSecret}`,
      "utf8",
    ).toString("base64");

    try {
      const res = await this.fetch(this.resolveUrl(endpoint), {
        method: "POST",
        headers: { Authorization: `Basic ${authorization}` },
        body: "grant_type=client_credentials&scope=read write",
      });

      if (res.status >= 400) {
        return { success: false, error: `Access token request failed: ${res.status}`, body: res.body };
      }

      let tokenResponse: { access_token?: string };
      try {
        tokenResponse = JSON.parse(res.body) as { access_token?: string };
      } catch {
        return { success: false, error: "Failed to parse access token response" };
      }

      if (!tokenResponse.access_token) {
        return { success: false, error: "Access token response did not contain an access token" };
      }

      this.oauth2Token = tokenResponse.access_token;
      return { success: true };
    } catch (e) {
      return { success: false, error: (e as Error).message };
    }
  }

  async getAvailableExams(): Promise<ServerResult<{ exams: SebExamRecord[] }>> {
    const endpoint = this.getEndpoint("seb-handshake-endpoint");
    if (!this.api || !endpoint || !this.oauth2Token) {
      return { success: false, error: "Not connected" };
    }

    const clientInfo = `client_id=${encodeURIComponent(this.clientUserId)}`;
    const machineInfo = `seb_machine_name=${encodeURIComponent(this.machineName)}`;
    const versionInfo = `seb_os_name=${encodeURIComponent(this.osName)}&seb_version=${encodeURIComponent(this.sebVersion)}`;
    const instId = `institutionId=${encodeURIComponent(this.institution)}`;
    const body = `${instId}&${clientInfo}&${machineInfo}&${versionInfo}${this.examId ? "&examId=" + encodeURIComponent(this.examId) : ""}`;

    try {
      const res = await this.fetch(this.resolveUrl(endpoint), {
        method: "POST",
        headers: { Authorization: `Bearer ${this.oauth2Token}` },
        body,
      });

      if (res.status >= 400) {
        return { success: false, error: `Handshake failed: ${res.status}`, body: res.body };
      }

      const connToken = this.headerString(res.headers, "sebconnectiontoken");
      if (connToken) {
        this.connectionToken = connToken;
      }
      this.appSignatureKeySalt = this.headerString(res.headers, "sebexamsalt");
      const serverBek = this.headerString(res.headers, "sebserverbek");
      if (serverBek) {
        this.serverBrowserExamKey = serverBek;
      }

      let exams: SebExamRecord[] = [];
      try {
        exams = JSON.parse(res.body) as SebExamRecord[];
      } catch {
        return { success: false, error: "Failed to parse exams JSON" };
      }

      return { success: true, exams };
    } catch (e) {
      return { success: false, error: (e as Error).message };
    }
  }

  async selectExam(examId: string | number): Promise<ServerResult<{ appSignatureKeySalt: string | null }>> {
    const endpoint = this.getEndpoint("seb-handshake-endpoint");
    if (!this.connectionToken || !endpoint || !this.oauth2Token) {
      return { success: false, error: "Not connected" };
    }

    try {
      const res = await this.fetch(this.resolveUrl(endpoint), {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${this.oauth2Token}`,
          SEBConnectionToken: this.connectionToken,
        },
        body: `examId=${encodeURIComponent(String(examId))}`,
      });

      if (res.status >= 400) {
        return { success: false, error: `Select exam failed: ${res.status}` };
      }

      this.appSignatureKeySalt = this.headerString(res.headers, "sebexamsalt");
      const serverBek = this.headerString(res.headers, "sebserverbek");
      if (serverBek) {
        this.serverBrowserExamKey = serverBek;
      }

      return { success: true, appSignatureKeySalt: this.appSignatureKeySalt };
    } catch (e) {
      return { success: false, error: (e as Error).message };
    }
  }

  async establishConnection(
    examId: string | number,
    userSessionId = "",
    appSignatureKey = "",
  ): Promise<ServerResult> {
    const endpoint = this.getEndpoint("seb-handshake-endpoint");
    if (!this.connectionToken || !endpoint || !this.oauth2Token) {
      return { success: false, error: "Not connected" };
    }

    const params: string[] = [];
    if (examId) params.push(`examId=${encodeURIComponent(String(examId))}`);
    if (userSessionId) params.push(`seb_user_session_id=${encodeURIComponent(userSessionId)}`);
    if (appSignatureKey) params.push(`seb_signature_key=${encodeURIComponent(appSignatureKey)}`);

    try {
      const res = await this.fetch(this.resolveUrl(endpoint), {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${this.oauth2Token}`,
          SEBConnectionToken: this.connectionToken,
        },
        body: params.join("&"),
      });

      if (res.status >= 400) {
        return { success: false, error: `Establish connection failed: ${res.status}`, body: res.body };
      }

      this.appSignatureKeySalt =
        this.headerString(res.headers, "sebexamsalt") || this.appSignatureKeySalt;
      const serverBek = this.headerString(res.headers, "sebserverbek");
      if (serverBek) {
        this.serverBrowserExamKey = serverBek;
      }

      return { success: true };
    } catch (e) {
      return { success: false, error: (e as Error).message };
    }
  }

  async downloadExamConfig(
    examId: string | number,
  ): Promise<ServerResult<{ configBuffer: Buffer }>> {
    const endpoint = this.getEndpoint("seb-configuration-endpoint");
    if (!this.connectionToken || !endpoint || !this.oauth2Token) {
      return { success: false, error: "Not connected" };
    }

    const url = new URL(this.resolveUrl(endpoint));
    if (examId) {
      url.searchParams.set("examId", String(examId));
    }

    try {
      const res = await this.fetch(url.toString(), {
        method: "GET",
        headers: {
          Accept: "application/octet-stream, application/json, */*",
          Authorization: `Bearer ${this.oauth2Token}`,
          SEBConnectionToken: this.connectionToken,
        },
      });

      if (res.status >= 400) {
        return { success: false, error: `Exam config download failed: ${res.status}`, body: res.body };
      }

      return { success: true, configBuffer: res.bodyBuffer };
    } catch (e) {
      return { success: false, error: (e as Error).message };
    }
  }

  async sendPing(
    instructionConfirm = "",
  ): Promise<ServerResult<{ instruction: ServerInstruction | null }>> {
    const endpoint = this.getEndpoint("seb-ping-endpoint");
    if (!this.connectionToken || !endpoint || !this.oauth2Token) {
      return { success: false, error: "Not connected" };
    }

    this.pingNumber += 1;
    let body = `timestamp=${Date.now()}&ping-number=${this.pingNumber}`;
    if (instructionConfirm) {
      body += `&instruction-confirm=${encodeURIComponent(instructionConfirm)}`;
    }

    try {
      const res = await this.fetch(this.resolveUrl(endpoint), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.oauth2Token}`,
          SEBConnectionToken: this.connectionToken,
        },
        body,
      });

      if (res.status >= 400) {
        return { success: false, error: `Ping failed: ${res.status}`, body: res.body };
      }

      let instruction: ServerInstruction | null = null;
      if (res.body && res.body.trim().length > 0) {
        try {
          instruction = JSON.parse(res.body) as ServerInstruction;
        } catch {
          instruction = null;
        }
      }

      return { success: true, instruction };
    } catch (e) {
      return { success: false, error: (e as Error).message };
    }
  }

  async disconnect(): Promise<ServerResult> {
    const endpoint = this.getEndpoint("seb-handshake-endpoint");
    if (!this.connectionToken || !endpoint || !this.oauth2Token) return { success: true };

    try {
      await this.fetch(this.resolveUrl(endpoint), {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${this.oauth2Token}`,
          SEBConnectionToken: this.connectionToken,
        },
      });
      this.connectionToken = null;
      return { success: true };
    } catch (e) {
      return { success: false, error: (e as Error).message };
    }
  }
}

function safeUserName(): string {
  try {
    return os.userInfo().username;
  } catch {
    return os.hostname();
  }
}
