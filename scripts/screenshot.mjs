// Captures docs/screenshot.png with Playwright.
//
// The app runs unchanged. The embedding endpoint is served from a real fixture
// (test/fixtures/king-man-woman-embeddings.json, captured from Pollinations for
// the model in puzzles.js) and the account endpoints are stubbed so the connect
// widget shows its signed-in state without needing a secret in CI.
import { spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = Number(process.env.SCREENSHOT_PORT || 4173);
const baseUrl = `http://127.0.0.1:${port}/`;

const fixture = JSON.parse(
    await readFile(
        new URL(
            "../test/fixtures/king-man-woman-embeddings.json",
            import.meta.url,
        ),
        "utf8",
    ),
);
const vectors = new Map();
for (const entry of fixture.response.data) {
    vectors.set(
        fixture.words[entry.index].toLowerCase(),
        entry.embedding,
    );
}

function startServer() {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["scripts/serve.mjs"], {
            cwd: root,
            env: { ...process.env, PORT: String(port) },
            stdio: ["ignore", "pipe", "inherit"],
        });
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error("Static server did not start in time"));
        }, 10_000);
        child.stdout.on("data", (chunk) => {
            if (String(chunk).includes("preview")) {
                clearTimeout(timer);
                resolve(child);
            }
        });
        child.on("exit", (code) => {
            clearTimeout(timer);
            reject(new Error(`Static server exited early with code ${code}`));
        });
    });
}

const server = await startServer();
const launchOptions = {};
if (process.env.SCREENSHOT_NO_SANDBOX === "1") {
    // Needed inside unprivileged containers where Chromium's sandbox is unavailable.
    launchOptions.chromiumSandbox = false;
    launchOptions.args = ["--no-sandbox", "--disable-dev-shm-usage"];
}
const browser = await chromium.launch(launchOptions);
const pageErrors = [];
const externalRequests = [];

try {
    const context = await browser.newContext({
        viewport: { width: 1600, height: 900 },
        deviceScaleFactor: 1,
        colorScheme: "dark",
    });
    const page = await context.newPage();

    page.on("pageerror", (error) => pageErrors.push(String(error)));
    page.on("console", (message) => {
        if (message.type() === "error") pageErrors.push(message.text());
    });
    page.on("request", (request) => {
        const url = request.url();
        if (!url.startsWith(baseUrl)) externalRequests.push(url);
    });

    await page.addInitScript(() => {
        sessionStorage.setItem("polli::token", "sk_screenshot_preview");
    });

    await page.route(
        "https://gen.pollinations.ai/v1/embeddings",
        async (route) => {
            const request = route.request();
            const body = request.postDataJSON();
            const authorization = request.headers().authorization || "";
            if (
                request.method() !== "POST" ||
                authorization !== "Bearer sk_screenshot_preview" ||
                !Array.isArray(body.input)
            ) {
                await route.fulfill({
                    status: 400,
                    contentType: "application/json",
                    body: JSON.stringify({ error: { message: "Bad fixture request" } }),
                });
                return;
            }
            const data = body.input.map((text, index) => {
                const embedding = vectors.get(String(text).toLowerCase());
                if (!embedding) {
                    throw new Error(`No fixture embedding for "${text}"`);
                }
                return { object: "embedding", index, embedding };
            });
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                    object: "list",
                    data,
                    model: fixture.model,
                    usage: {
                        prompt_tokens: body.input.length,
                        total_tokens: body.input.length,
                    },
                }),
            });
        },
    );

    await page.route(
        "https://enter.pollinations.ai/api/account/**",
        async (route) => {
            const pathname = new URL(route.request().url()).pathname;
            let payload = {};
            if (pathname.endsWith("/profile")) {
                payload = {
                    name: "giel-arch",
                    githubUsername: "giel-arch",
                    image: null,
                };
            } else if (pathname.endsWith("/key")) {
                payload = {
                    id: "key_screenshot_preview",
                    pollenBudget: 0.5,
                    permissions: {
                        models: ["openai/text-embedding-3-small"],
                    },
                };
            } else if (pathname.endsWith("/balance")) {
                payload = {
                    accountBalance: { paid: 0.25, tier: 0.33 },
                };
            }
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify(payload),
            });
        },
    );

    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForFunction(
        () =>
            document.querySelector("polli-connect")?.apiKey ===
                "sk_screenshot_preview" &&
            document.getElementById("status-label")?.textContent ===
                "Connected",
        null,
        { timeout: 20_000 },
    );

    async function brew(word, expectedRows) {
        await page.fill("#guess-input", word);
        await page.click("#brew-button");
        await page.waitForFunction(
            (count) =>
                document.querySelectorAll(".guess-row").length === count &&
                !document.getElementById("brew-button").disabled,
            expectedRows,
            { timeout: 10_000 },
        );
    }

    await brew("leader", 1);
    await brew("prince", 2);
    await brew("queen", 3);

    await page.waitForSelector("#result-panel:not([hidden])");
    const resultTitle = await page.textContent("#result-title");
    if (!resultTitle?.includes("Stabilized in 3 brews")) {
        throw new Error(`Unexpected result title: ${resultTitle}`);
    }

    // Let row entrance animations and meter widths settle before capturing.
    await page.waitForTimeout(1200);
    await mkdir(new URL("../docs/", import.meta.url), { recursive: true });
    await page.screenshot({
        path: fileURLToPath(new URL("../docs/screenshot.png", import.meta.url)),
        type: "png",
    });

    const rows = await page.$$eval(".guess-row", (items) =>
        items.map((item) => item.textContent.replace(/\s+/g, " ").trim()),
    );
    console.log("Rows:", rows);
    console.log(
        "External requests:",
        [...new Set(externalRequests.map((url) => new URL(url).host))].join(", "),
    );
    console.log("Result:", resultTitle);
    if (pageErrors.length > 0) {
        throw new Error(`Page errors:\n${pageErrors.join("\n")}`);
    }
} finally {
    await browser.close();
    server.kill();
}
