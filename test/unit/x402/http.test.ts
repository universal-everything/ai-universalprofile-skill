import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";
import { request } from "../../../src/x402/http.ts";

const { get, lookup } = vi.hoisted(() => ({ get: vi.fn(), lookup: vi.fn() }));
vi.mock("node:https", () => ({ get }));
vi.mock("node:dns", () => ({ lookup }));
const url = "https://api.example.org/report";

function reply(statusCode: number, headersDistinct: Record<string, string[]>, body = "") {
  get.mockImplementationOnce((_url, _options, send) => {
    const message = Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headersDistinct });
    queueMicrotask(() => send(message));
    return new EventEmitter();
  });
}

beforeEach(() => {
  get.mockReset();
  lookup.mockReset();
});

it("validates the IP used by the socket and never forwards a payment to a redirect", async () => {
  reply(402, { "payment-required": ["challenge"] });
  expect(await request(url)).toMatchObject({ status: 402, required: "challenge" });
  expect(get.mock.calls[0][1].headers).toEqual({});
  const options = get.mock.calls[0][1];
  expect(options).toMatchObject({ family: 4, agent: false });
  for (const ip of ["127.0.0.1", "1.1.1.1", "169.254.169.254"]) {
    lookup.mockImplementationOnce((_host, _opts, done) => done(null, ip));
    const cb = vi.fn();
    options.lookup("api.example.org", {}, cb);
    if (ip === "1.1.1.1") expect(cb).toHaveBeenCalledWith(null, ip, 4);
    else expect(cb).toHaveBeenCalledWith(expect.any(Error), "", 4);
  }
  reply(307, { location: ["https://different.example.org"] });
  expect((await request(url, "paid")).status).toBe(307);
  expect(get.mock.calls[1][1].headers).toEqual({ "PAYMENT-SIGNATURE": "paid" });
  expect(get).toHaveBeenCalledTimes(2);
});

it("limits response bytes and suppresses raw network errors", async () => {
  reply(200, { "payment-response": ["receipt"] }, "result");
  expect(await request(url, "paid")).toMatchObject({ status: 200, response: "receipt", body: "result" });
  reply(200, {}, "a".repeat(262145));
  await expect(request(url, "paid")).resolves.toMatchObject({ bodyError: "oversize", status: 200 });
  get.mockImplementationOnce(() => { throw new Error("sensitive header"); });
  await expect(request(url, "paid")).rejects.toThrow(/^x402 HTTPS/);
});

it("records headers before the stream fails and never returns a partial or invalid body", async () => {
  for (const reason of ["oversize", "interrupted", "invalid-utf8"]) {
    const seen: string[] = [];
    get.mockImplementationOnce((_url, _options, send) => {
      const message = Object.assign(new Readable({ read() {} }), {
        statusCode: 200, headersDistinct: { "payment-response": ["receipt"] },
      });
      queueMicrotask(() => {
        send(message);
        seen.push("stream");
        if (reason === "interrupted") message.destroy(new Error("private transport details"));
        else {
          message.push(reason === "oversize" ? Buffer.alloc(262145) : Buffer.from([255]));
          message.push(null);
        }
      });
      return new EventEmitter();
    });
    const result = await request(url, "paid", async h => { seen.push(h.response!); });
    expect(seen).toEqual(["receipt", "stream"]);
    expect(result).toMatchObject({ status: 200, response: "receipt", body: "", bodyError: reason });
  }
});
