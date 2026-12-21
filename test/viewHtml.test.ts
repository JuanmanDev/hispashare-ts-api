import vm from "node:vm";
import * as cheerio from "cheerio";
import { describe, expect, it } from "vitest";
import { viewHtml } from "../src/ui/viewHtml.js";

function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value).replaceAll('"', "&quot;");
}

class FakeClassList {
  private readonly classes = new Set<string>();

  constructor(initial = "") {
    for (const token of initial.split(/\s+/)) {
      if (token) this.classes.add(token);
    }
  }

  add(...tokens: string[]): void {
    for (const token of tokens) this.classes.add(token);
  }

  remove(...tokens: string[]): void {
    for (const token of tokens) this.classes.delete(token);
  }

  contains(token: string): boolean {
    return this.classes.has(token);
  }

  toString(): string {
    return Array.from(this.classes).join(" ");
  }
}

class FakeElement {
  readonly tagName: string;
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, Array<() => void>>();
  readonly classList: FakeClassList;
  private _textContent = "";
  private _disabled = false;

  constructor(tagName: string, id?: string, className?: string) {
    this.tagName = tagName.toLowerCase();
    if (id) this.attributes.set("id", id);
    this.classList = new FakeClassList(className);
    if (className) this.attributes.set("class", className);
  }

  get innerHTML(): string {
    return this.children.map((child) => child.toHtml()).join("");
  }

  set innerHTML(_value: string) {
    throw new Error("innerHTML assignment is forbidden in viewHtml");
  }

  get textContent(): string {
    return this._textContent + this.children.map((c) => c.textContent).join("");
  }

  set textContent(value: string) {
    this._textContent = value == null ? "" : String(value);
    this.children.length = 0;
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(value: string) {
    this.attributes.set("class", value);
  }

  get title(): string {
    return this.attributes.get("title") ?? "";
  }

  set title(value: string) {
    this.attributes.set("title", value);
  }

  get href(): string {
    return this.attributes.get("href") ?? "";
  }

  set href(value: string) {
    this.attributes.set("href", value);
  }

  get src(): string {
    return this.attributes.get("src") ?? "";
  }

  set src(value: string) {
    this.attributes.set("src", value);
  }

  get type(): string {
    return this.attributes.get("type") ?? "";
  }

  set type(value: string) {
    this.attributes.set("type", value);
  }

  get colSpan(): number {
    return Number(this.attributes.get("colspan") ?? "1");
  }

  set colSpan(value: number) {
    this.attributes.set("colspan", String(value));
  }

  get disabled(): boolean {
    return this._disabled;
  }

  set disabled(value: boolean) {
    this._disabled = Boolean(value);
    if (this._disabled) {
      this.attributes.set("disabled", "");
    } else {
      this.attributes.delete("disabled");
    }
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this._disabled = false;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this._textContent = "";
    this.children.length = 0;
    for (const node of nodes) {
      this.children.push(node);
    }
  }

  addEventListener(event: string, listener: () => void): void {
    const existing = this.listeners.get(event) ?? [];
    existing.push(listener);
    this.listeners.set(event, existing);
  }

  click(): void {
    for (const listener of this.listeners.get("click") ?? []) {
      listener();
    }
  }

  toHtml(): string {
    const attrs = Array.from(this.attributes.entries())
      .map(([k, v]) => ` ${k}="${escapeHtmlAttr(v)}"`)
      .join("");
    const inner =
      escapeHtmlText(this._textContent) +
      this.children.map((child) => child.toHtml()).join("");
    return `<${this.tagName}${attrs}>${inner}</${this.tagName}>`;
  }
}

interface ViewHarness {
  emitUpdate: (context: unknown) => void;
  elements: Record<string, FakeElement>;
  headerSection: FakeElement;
  getCopiedText: () => string | null;
}

async function mountViewHtml(): Promise<ViewHarness> {
  const scriptMatch = viewHtml.match(/<script type="module">([\s\S]*?)<\/script>/);
  if (!scriptMatch || !scriptMatch[1]) {
    throw new Error("Could not extract module script from viewHtml");
  }

  // Strip the remote esm.sh import so we can execute the script locally with a mock App.
  const scriptBody = scriptMatch[1].replace(
    /import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];?/,
    ""
  );

  const ids = [
    "loading",
    "content",
    "poster",
    "title",
    "originalTitle",
    "director",
    "actors",
    "genres",
    "imdbRating",
    "userRating",
    "synopsis",
    "copyAllBtn",
    "linksBody",
    "commentsSection",
    "commentsList",
  ] as const;

  const elements: Record<string, FakeElement> = {};
  for (const id of ids) {
    const tag = id === "poster" ? "img" : id === "linksBody" ? "tbody" : id === "copyAllBtn" ? "button" : "div";
    elements[id] = new FakeElement(tag, id);
  }
  elements.poster!.src = "";
  const headerSection = new FakeElement("div", undefined, "glass-panel header-section");

  let updateHandler: ((context: unknown) => void) | null = null;
  let copiedText: string | null = null;

  class MockPostMessageTransport {
    constructor(_target: unknown) {}
  }

  class MockApp {
    constructor(_transport: unknown) {}
    async connect(): Promise<void> {}
    on(event: string, handler: (context: unknown) => void): void {
      if (event === "update") {
        updateHandler = handler;
      }
    }
  }

  const fakeDocument = {
    getElementById(id: string): FakeElement {
      const el = elements[id];
      if (!el) throw new Error(`Unexpected getElementById('${id}')`);
      return el;
    },
    querySelector(selector: string): FakeElement {
      if (selector === ".header-section") return headerSection;
      throw new Error(`Unexpected querySelector('${selector}')`);
    },
    createElement(tagName: string): FakeElement {
      return new FakeElement(tagName);
    },
  };

  const sandbox = {
    App: MockApp,
    PostMessageTransport: MockPostMessageTransport,
    document: fakeDocument,
    window: { parent: {} },
    navigator: {
      clipboard: {
        writeText: async (text: string) => {
          copiedText = text;
        },
      },
    },
    URL,
    console,
    setTimeout,
  };

  vm.runInNewContext(scriptBody, sandbox);
  // Flush microtasks so `await app.connect()` inside `init()` registers the update handler.
  await new Promise((resolve) => setImmediate(resolve));

  if (!updateHandler) {
    throw new Error("viewHtml did not register an 'update' handler on App");
  }

  return {
    emitUpdate: updateHandler,
    elements,
    headerSection,
    getCopiedText: () => copiedText,
  };
}

describe("viewHtml safe DOM rendering", () => {
  it("does not contain any innerHTML usage", () => {
    expect(viewHtml).not.toContain("innerHTML");
  });

  it("renders inert HTML tags and quotes in comments and links as verbatim text without DOM injection", async () => {
    const harness = await mountViewHtml();

    const commentMarker = '<span data-inert-xss="comment-marker">inert-xss-marker</span>';
    const linkTitleMarker = 'Film" data-inert-xss="link-attr-marker';

    harness.emitUpdate({
      data: {
        title: "Test Movie",
        originalTitle: "Original <b>Title</b>",
        director: "Director",
        actors: "Actor A",
        genres: "Sci-Fi",
        imdbRating: "8.5",
        userRating: "9.0",
        synopsis: "Synopsis",
        posterUrl: "https://www.hispashare.org/poster.jpg",
        comments: [
          {
            author: 'Alice" <img src=x onerror=alert(1)>',
            date: '2026-01-01"><script>alert(1)</script>',
            text: commentMarker,
          },
        ],
        links: [
          {
            type: "ed2k",
            title: linkTitleMarker,
            size: "1.4 GB <b>raw</b>",
            downloads: "42 <svg onload=alert(1)>",
            audio: ['Spanish" <i>tag</i>'],
            subtitles: ["English <script>x</script>"],
            url: 'ed2k://|file|Film.mkv|12345|ABCDEF|/',
          },
        ],
      },
    });

    const $comments = cheerio.load(harness.elements.commentsList!.toHtml());
    expect($comments('[data-inert-xss="comment-marker"]').length).toBe(0);
    expect($comments("img").length).toBe(0);
    expect($comments("script").length).toBe(0);
    expect($comments(".comment-text").text()).toBe(commentMarker);
    expect($comments(".comment-author").text()).toContain('Alice" <img src=x onerror=alert(1)>');
    expect($comments(".comment-date").text()).toBe(' (2026-01-01"><script>alert(1)</script>)');

    const $links = cheerio.load(`<table>${harness.elements.linksBody!.toHtml()}</table>`);
    expect($links('[data-inert-xss="link-attr-marker"]').length).toBe(0);
    expect($links("b, svg, i, script").length).toBe(0);

    const firstRowTds = $links("tbody tr").first().find("td");
    expect(firstRowTds.eq(0).text()).toBe(linkTitleMarker);
    expect(firstRowTds.eq(0).attr("title")).toBe(linkTitleMarker);
    expect(firstRowTds.eq(1).text()).toBe("1.4 GB <b>raw</b>");
    expect(firstRowTds.eq(2).text()).toBe("42 <svg onload=alert(1)>");
    expect(firstRowTds.eq(3).text()).toBe('Spanish" <i>tag</i>');
    expect(firstRowTds.eq(4).text()).toBe("English <script>x</script>");
    expect(firstRowTds.eq(5).find("a").attr("href")).toBe("ed2k://|file|Film.mkv|12345|ABCDEF|/");
  });

  it("enforces URL scheme allowlists on download links and poster images", async () => {
    const harness = await mountViewHtml();

    harness.emitUpdate({
      data: {
        title: "URL Safety Test",
        posterUrl: "javascript:alert(1)",
        comments: [],
        links: [
          {
            title: "ED2K Link",
            size: "1 GB",
            downloads: "10",
            audio: ["ES"],
            subtitles: [],
            url: "ed2k://|file|Safe.mkv|100|ABC|/",
          },
          {
            title: "HTTPS Link",
            size: "2 GB",
            downloads: "20",
            audio: ["EN"],
            subtitles: [],
            url: "https://www.hispashare.org/?view=title&id=1",
          },
          {
            title: "HTTP Link",
            size: "3 GB",
            downloads: "30",
            audio: [],
            subtitles: [],
            url: "http://example.com/file.mkv",
          },
          {
            title: "Javascript Link",
            size: "4 GB",
            downloads: "40",
            audio: [],
            subtitles: [],
            url: "javascript:alert(document.cookie)",
          },
          {
            title: "Data Link",
            size: "5 GB",
            downloads: "50",
            audio: [],
            subtitles: [],
            url: "data:text/html,<script>alert(1)</script>",
          },
          {
            title: "Relative Link",
            size: "6 GB",
            downloads: "60",
            audio: [],
            subtitles: [],
            url: "/relative/path",
          },
        ],
      },
    });

    // Unsafe poster URL must be hidden and have no src attribute
    expect(harness.elements.poster!.style.display).toBe("none");
    expect(harness.elements.poster!.getAttribute("src")).toBeNull();

    const $links = cheerio.load(`<table>${harness.elements.linksBody!.toHtml()}</table>`);
    const rows = $links("tbody tr");
    expect(rows.length).toBe(6);

    // Allowed schemes render <a> with href
    expect(rows.eq(0).find("a").attr("href")).toBe("ed2k://|file|Safe.mkv|100|ABC|/");
    expect(rows.eq(1).find("a").attr("href")).toBe("https://www.hispashare.org/?view=title&id=1");
    expect(rows.eq(2).find("a").attr("href")).toBe("http://example.com/file.mkv");

    // Disallowed schemes render disabled <button> with no href
    for (const idx of [3, 4, 5]) {
      const actionCell = rows.eq(idx).find("td").eq(5);
      expect(actionCell.find("a").length).toBe(0);
      expect(actionCell.find("[href]").length).toBe(0);
      expect(actionCell.find("button[disabled]").length).toBe(1);
    }

    // Copy All button only copies validated URLs
    harness.elements.copyAllBtn!.click();
    expect(harness.getCopiedText()).toBe(
      [
        "ed2k://|file|Safe.mkv|100|ABC|/",
        "https://www.hispashare.org/?view=title&id=1",
        "http://example.com/file.mkv",
      ].join("\n")
    );

    // Poster rejects ed2k: and data: schemes, accepts https:
    harness.emitUpdate({
      data: {
        title: "Poster Scheme Check",
        posterUrl: "ed2k://|file|poster.jpg|1|ABC|/",
        comments: [],
        links: [],
      },
    });
    expect(harness.elements.poster!.style.display).toBe("none");
    expect(harness.elements.poster!.getAttribute("src")).toBeNull();

    harness.emitUpdate({
      data: {
        title: "Poster Scheme Check Valid",
        posterUrl: "https://www.hispashare.org/img/poster.jpg",
        comments: [],
        links: [],
      },
    });
    expect(harness.elements.poster!.style.display).toBe("");
    expect(harness.elements.poster!.getAttribute("src")).toBe(
      "https://www.hispashare.org/img/poster.jpg"
    );
  });

  it("handles missing or null fields without rendering 'undefined' and supports search_hispashare arrays", async () => {
    const harness = await mountViewHtml();

    harness.emitUpdate({
      data: {
        title: "Null Fields Movie",
        posterUrl: null,
        comments: [{ author: null, date: undefined, text: null }],
        links: [{ title: undefined, size: null, downloads: undefined, audio: null, subtitles: null, url: null }],
      },
    });

    expect(harness.elements.commentsList!.textContent).not.toContain("undefined");
    expect(harness.elements.linksBody!.textContent).not.toContain("undefined");

    // search_hispashare returns SearchResult[] ({ title, year, url })
    harness.emitUpdate({
      data: [
        {
          title: "Blade Runner",
          year: 1982,
          url: "https://www.hispashare.org/?view=title&id=42",
        },
        {
          title: "Malicious Result",
          year: 2026,
          url: "javascript:alert(1)",
        },
      ],
    });

    expect(harness.headerSection.style.display).toBe("none");
    expect(harness.elements.commentsSection!.style.display).toBe("none");
    expect(harness.elements.linksBody!.textContent).not.toContain("undefined");

    const $links = cheerio.load(`<table>${harness.elements.linksBody!.toHtml()}</table>`);
    const rows = $links("tbody tr");
    expect(rows.length).toBe(2);
    expect(rows.eq(0).find("td").eq(0).text()).toBe("Blade Runner");
    expect(rows.eq(0).find("td").eq(1).text()).toBe("-");
    expect(rows.eq(0).find("td").eq(2).text()).toBe("-");
    expect(rows.eq(0).find("a").attr("href")).toBe("https://www.hispashare.org/?view=title&id=42");

    expect(rows.eq(1).find("a").length).toBe(0);
    expect(rows.eq(1).find("button[disabled]").length).toBe(1);
  });

  it("renders empty-state row safely when no links exist", async () => {
    const harness = await mountViewHtml();

    harness.emitUpdate({ data: [] });

    const $links = cheerio.load(`<table>${harness.elements.linksBody!.toHtml()}</table>`);
    const td = $links("tbody tr td");
    expect(td.length).toBe(1);
    expect(td.attr("colspan")).toBe("6");
    expect(td.text()).toBe("No links found");
  });
});
