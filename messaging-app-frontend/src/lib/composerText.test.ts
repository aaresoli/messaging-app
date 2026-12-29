import { beforeEach, describe, expect, it } from "vitest";
import { clearDrafts, loadDraft, saveDraft } from "./drafts";
import { MAX_IMAGE_BYTES, imageProblem, pastedFiles } from "./images";
import { splitLinks } from "./links";

const links = (text: string) => splitLinks(text).flatMap((part) => part.href ?? []);

describe("splitLinks", () => {
  it("keeps every character and marks only the address", () => {
    const text = "See https://example.com/a?b=1#c, then reply.";
    expect(splitLinks(text)).toEqual([
      { text: "See " },
      { text: "https://example.com/a?b=1#c", href: "https://example.com/a?b=1#c" },
      { text: ", then reply." },
    ]);
  });

  it("leaves out punctuation and brackets around an address, but keeps its own", () => {
    expect(links("(https://example.com)")).toEqual(["https://example.com"]);
    expect(links("https://en.wikipedia.org/wiki/Fern_(plant).")).toEqual([
      "https://en.wikipedia.org/wiki/Fern_(plant)",
    ]);
    expect(links("https://a.com https://b.com!")).toEqual(["https://a.com", "https://b.com"]);
  });

  it("links nothing but http and https", () => {
    for (const text of [
      "javascript://alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "ftp://example.com",
      "https://",
      "example.com",
    ]) {
      expect(links(text)).toEqual([]);
      expect(splitLinks(text).map((part) => part.text).join("")).toBe(text);
    }
  });
});

describe("drafts", () => {
  beforeEach(() => localStorage.clear());

  it("keeps one per chat and person, and forgets an empty one", () => {
    saveDraft("me", "a", "hello");
    saveDraft("me", "b", "bye");
    expect(loadDraft("me", "a")).toBe("hello");
    expect(loadDraft("you", "a")).toBe("");
    saveDraft("me", "a", "");
    expect(localStorage).toHaveLength(1);
  });

  it("clears the drafts and nothing else", () => {
    localStorage.setItem("theme", "dark");
    saveDraft("me", "a", "hello");
    saveDraft("me", "b", "bye");
    clearDrafts();
    expect(Object.keys(localStorage)).toEqual(["theme"]);
  });
});

describe("images", () => {
  const image = (size: number) => {
    const file = new File(["x"], "photo.png", { type: "image/png" });
    Object.defineProperty(file, "size", { value: size });
    return file;
  };

  it("accepts up to 5 MB and explains what is wrong otherwise", () => {
    expect(imageProblem(image(MAX_IMAGE_BYTES))).toBeNull();
    expect(imageProblem(image(MAX_IMAGE_BYTES + 1))).toContain("5.1 MB");
    expect(imageProblem(new File(["x"], "drawing.svg", { type: "image/svg+xml" }))).toContain(
      "Use a JPEG",
    );
    expect(imageProblem(new File(["x"], "notes.pdf", { type: "application/pdf" }))).toContain(
      "not an image",
    );
  });

  it("prefers copied text over the picture that came with it", () => {
    const data = (text: string) =>
      ({ files: [image(1)], getData: () => text }) as unknown as DataTransfer;
    expect(pastedFiles(data(""))).toHaveLength(1);
    expect(pastedFiles(data("photo.png"))).toHaveLength(1);
    expect(pastedFiles(data("A1\tB1"))).toHaveLength(0);
  });
});
