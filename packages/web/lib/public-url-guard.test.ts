import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import axios from "axios";
import {
  assertPublicHttpUrl,
  BlockedUrlError,
  isLiteralPrivateHost,
  isPublicAddress,
  publicOnlyRequestOptions,
} from "./public-url-guard";

describe("isPublicAddress", () => {
  it("refuses private, loopback, link-local, metadata and reserved addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fe80::1",
      "fd00::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "64:ff9b::a00:1",
      "not-an-ip",
    ])
      assert.equal(isPublicAddress(ip), false, ip);
  });

  it("allows public addresses", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "104.16.0.1", "2606:4700::1111", "2001:4860:4860::8888", "::ffff:8.8.8.8"])
      assert.equal(isPublicAddress(ip), true, ip);
  });
});

describe("assertPublicHttpUrl", () => {
  const resolveTo = (...ips: string[]) => async () => ips;

  it("accepts a public http(s) site", async () => {
    const url = await assertPublicHttpUrl("https://docs.example.com/start", resolveTo("93.184.216.34"));
    assert.equal(url.hostname, "docs.example.com");
  });

  it("refuses other schemes, credentials and private hosts", async () => {
    for (const [raw, ips] of [
      ["file:///etc/passwd", []],
      ["ftp://example.com", ["93.184.216.34"]],
      ["https://user:pass@example.com", ["93.184.216.34"]],
      ["http://127.0.0.1:5432", []],
      ["http://[::1]/", []],
      ["http://169.254.169.254/latest/meta-data/", []],
      ["https://internal.example.com", ["10.0.0.5"]],
      // One private address among public ones is enough to refuse.
      ["https://mixed.example.com", ["93.184.216.34", "192.168.0.2"]],
      ["not a url", []],
    ] as [string, string[]][])
      await assert.rejects(assertPublicHttpUrl(raw, resolveTo(...ips)), BlockedUrlError, raw);
  });

  it("says when a host can't be found", async () => {
    await assert.rejects(
      assertPublicHttpUrl("https://nope.invalid", async () => {
        throw new Error("ENOTFOUND");
      }),
      /Couldn't find nope.invalid/,
    );
  });

  it("spots queued URLs on literal private IPs", () => {
    assert.equal(isLiteralPrivateHost("http://10.0.0.1/a"), true);
    assert.equal(isLiteralPrivateHost("http://[::1]:3000/"), true);
    assert.equal(isLiteralPrivateHost("https://8.8.8.8/"), false);
    assert.equal(isLiteralPrivateHost("https://example.com/"), false);
  });
});

describe("publicOnlyRequestOptions with axios", () => {
  let server: http.Server;
  let port = 0;
  before(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/to-other-loopback") {
        res.writeHead(302, { Location: `http://127.0.0.2:${port}/secret` });
        return res.end();
      }
      if (req.url === "/to-file") {
        res.writeHead(302, { Location: "file:///etc/passwd" });
        return res.end();
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>secret</html>");
    });
    await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
    port = (server.address() as AddressInfo).port;
  });
  after(() => server.close());

  const get = (url: string, allowed?: (ip: string) => boolean) =>
    axios.get(url, { ...publicOnlyRequestOptions(allowed), maxRedirects: 5, timeout: 3000, proxy: false });

  it("won't connect to a host that resolves to a private address", async () => {
    await assert.rejects(get(`http://localhost:${port}/`), (e: Error) => /private or internal/.test(e.message));
  });

  it("connects when the address is allowed", async () => {
    const r = await get(`http://localhost:${port}/`, () => true);
    assert.equal(r.status, 200);
  });

  it("won't follow a redirect to a private literal IP", async () => {
    // Only 127.0.0.1 is "public" here, so the first hop connects and the redirect to 127.0.0.2 must be refused.
    const onlyFirst = (ip: string) => ip === "127.0.0.1";
    await assert.rejects(get(`http://127.0.0.1:${port}/to-other-loopback`, onlyFirst), (e: Error) =>
      /private or internal/.test(e.message),
    );
    assert.equal((await get(`http://127.0.0.1:${port}/`, onlyFirst)).status, 200);
  });

  it("won't follow a redirect off http(s)", async () => {
    await assert.rejects(get(`http://127.0.0.1:${port}/to-file`, () => true));
  });
});
