// @ts-check
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { stripVTControlCharacters, styleText } from "node:util";

/** An expected failure: what went wrong, and what to do about it. */
export class CliError extends Error {
  /** @param {string} message @param {string} [fix] */
  constructor(message, fix) {
    super(message);
    this.fix = fix;
  }
}

/** @typedef {"ok" | "warn" | "fail" | "info"} Status */

const MARKS = /** @type {const} */ ({
  ok: ["✓", "green"],
  warn: ["!", "yellow"],
  fail: ["✗", "red"],
  info: ["·", "gray"],
});
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const FRAME_MS = 90;
const LABEL_WIDTH = 16;

/** @param {number} ms */
export function duration(ms) {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Terminal output. With `json`, stdout carries one JSON object per line. */
export class Ui {
  /** @param {{ json?: boolean }} [options] */
  constructor({ json = false } = {}) {
    this.json = json;
    this.tty = Boolean(process.stdout.isTTY) && !json && process.env.TERM !== "dumb";
    this.interactive = this.tty && Boolean(process.stdin.isTTY);
    this.color = this.tty && !process.env.NO_COLOR;
  }

  /** @param {Parameters<typeof styleText>[0]} style @param {string} text */
  paint(style, text) {
    return this.color ? styleText(style, text, { validateStream: false }) : text;
  }

  /** @param {Record<string, unknown>} event */
  emit(event) {
    if (this.json) process.stdout.write(`${JSON.stringify(event)}\n`);
  }

  /** @param {string} [text] */
  print(text = "") {
    if (!this.json) process.stdout.write(`${text}\n`);
  }

  /** @param {string} text */
  heading(text) {
    this.print(`\n  ${this.paint("bold", text)}`);
  }

  /** @param {Status} status @param {string} label @param {string} [detail] @param {string} [fix] */
  line(status, label, detail = "", fix) {
    this.emit({ event: "line", status, label, detail, ...(fix ? { fix } : {}) });
    const [mark, color] = MARKS[status];
    this.print(
      `  ${this.paint(color, mark)} ${label.padEnd(LABEL_WIDTH)} ${this.paint("dim", detail)}`.trimEnd(),
    );
    if (fix) this.print(`    ${" ".repeat(LABEL_WIDTH)} ${fix}`);
  }

  /**
   * Shows work in progress, then its result. `work` may report progress.
   * @template T
   * @param {string} label
   * @param {(progress: (text: string) => void) => Promise<T>} work
   * @param {(result: T) => string} [describe]
   * @returns {Promise<T>}
   */
  async step(label, work, describe) {
    const started = Date.now();
    let note = "";
    let frame = 0;
    const draw = () => {
      const width = (process.stdout.columns || 80) - 1;
      const time = duration(Date.now() - started);
      const plain = `  ${FRAMES[frame++ % FRAMES.length]} ${label.padEnd(LABEL_WIDTH)} ${note || time}`;
      process.stdout.write(`\r\x1b[2K${this.paint("cyan", plain.slice(0, width))}`);
    };
    const timer = this.tty ? setInterval(draw, FRAME_MS) : undefined;
    const clear = () => {
      clearInterval(timer);
      if (this.tty) process.stdout.write("\r\x1b[2K");
    };
    try {
      const result = await work((text) => {
        note = stripVTControlCharacters(text).trim();
      });
      clear();
      const time = Date.now() - started > 2000 ? duration(Date.now() - started) : "";
      const detail = [describe?.(result), time].filter(Boolean).join(", ");
      this.line("ok", label, detail);
      return result;
    } catch (error) {
      clear();
      this.line("fail", label);
      throw error;
    }
  }

  /** @param {unknown} error */
  error(error) {
    const message = error instanceof Error ? error.message : String(error);
    const fix = error instanceof CliError ? error.fix : undefined;
    this.emit({ event: "error", message, ...(fix ? { fix } : {}) });
    if (this.json) return;
    process.stderr.write(`\n  ${this.paint("red", "✗")} ${message.replaceAll("\n", "\n    ")}\n`);
    if (fix) process.stderr.write(`    ${fix.replaceAll("\n", "\n    ")}\n`);
    process.stderr.write("\n");
  }

  /**
   * @param {string} question
   * @param {{ hidden?: boolean, signal?: AbortSignal }} [options] hidden: do not echo, for keys
   */
  async ask(question, { hidden = false, signal } = {}) {
    let muted = false;
    const output = new Writable({
      write(chunk, _encoding, done) {
        if (!muted) process.stdout.write(chunk);
        done();
      },
    });
    const prompt = createInterface({ input: process.stdin, output, terminal: true });
    // Readline takes Ctrl+C for itself while it is asking.
    prompt.on("SIGINT", () => process.kill(process.pid, "SIGINT"));
    // A closed terminal gives no answer at all, and nothing else would notice.
    const closed = new Promise((_, reject) => {
      prompt.once("close", () => reject(new CliError("No answer was given.", "Use --yes to take the defaults.")));
    });
    closed.catch(() => {});
    // The terminal is gone, and closing tries to change its mode once more.
    prompt.on("error", () => {});
    try {
      const answer = prompt.question(`  ${question} `, signal ? { signal } : {});
      muted = hidden;
      return String(await Promise.race([answer, closed])).trim();
    } finally {
      prompt.close();
      if (hidden) process.stdout.write("\n");
    }
  }

  /**
   * @template T
   * @param {string} question
   * @param {{ label: string, detail?: string, value: T }[]} options
   * @returns {Promise<T>}
   */
  async choose(question, options) {
    this.print(`\n  ${this.paint("bold", question)}`);
    const width = Math.max(...options.map((option) => option.label.length));
    options.forEach((option, index) => {
      this.print(
        `    ${this.paint("cyan", String(index + 1))}  ${option.label.padEnd(width)}  ` +
          this.paint("dim", option.detail ?? ""),
      );
    });
    for (;;) {
      const answer = await this.ask(`Number, or Enter for 1:`);
      const choice = options[answer === "" ? 0 : Number(answer) - 1];
      if (choice) return choice.value;
      this.print(`  Type a number from 1 to ${options.length}.`);
    }
  }

  /** @param {string} question */
  async confirm(question) {
    return /^(y|yes)?$/i.test(await this.ask(`${question} [Y/n]`));
  }
}
