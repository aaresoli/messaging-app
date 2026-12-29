import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../lib/api";
import { snippetParts } from "../../lib/messageSearch";
import { SearchResults } from "./SearchResults";

vi.mock("../../lib/api", () => ({ apiFetch: vi.fn() }));
const fetchMock = vi.mocked(apiFetch);

const result = (id: string, content: string) => ({
  id,
  chatId: "c1",
  chatName: "Product Room",
  isGroup: true,
  sender: { id: "u2", firstName: "Casey", lastName: "Park" },
  content,
  createdAt: "2026-01-02T03:04:05.000Z",
});
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("snippets", () => {
  const marked = (content: string, query: string) =>
    snippetParts(content, query)
      .filter((part) => part.match)
      .map((part) => part.text);

  it("marks every match without caring about case, and takes symbols literally", () => {
    expect(marked("Tea, tea and TEAM", "tea")).toEqual(["Tea", "tea", "TEA"]);
    expect(marked("a.c abc (50%) [x]", "a.c")).toEqual(["a.c"]);
    expect(marked("a (50%) [x]", "(50%) [x]")).toEqual(["(50%) [x]"]);
  });

  it("cuts long messages around the match and keeps emoji whole", () => {
    const parts = snippetParts(`${"😀".repeat(100)}xneedle${"😀".repeat(200)}`, "needle");
    const text = parts.map((part) => part.text).join("");
    expect(text.startsWith("…😀")).toBe(true);
    expect(text.endsWith("😀…")).toBe(true);
    // This throws on half an emoji.
    expect(() => encodeURIComponent(text)).not.toThrow();
    expect(text).toContain("needle");
  });
});

describe("SearchResults", () => {
  const show = (query: string, onOpen = vi.fn()) => (
    <SearchResults query={query} currentUserId="u1" onOpen={onOpen} />
  );

  it("waits for typing to pause and opens a result", async () => {
    fetchMock.mockResolvedValue({ results: [result("m1", "<b>Hello</b> there")], nextCursor: null });
    const onOpen = vi.fn();
    const { rerender } = render(show("he", onOpen));
    expect(screen.getByRole("status")).toHaveTextContent("Searching");
    await tick(200);
    rerender(show("hello", onOpen));
    await tick(299);
    expect(fetchMock).not.toHaveBeenCalled();
    await tick(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Hello").tagName).toBe("MARK");
    const row = screen.getByRole("button", { name: /Product Room/ });
    expect(row).toHaveTextContent("Casey Park: <b>Hello</b> there");
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledWith({ chatId: "c1", messageId: "m1" });
  });

  it("cancels a request that was replaced and ignores its answer", async () => {
    let answerFirst: (page: unknown) => void = () => undefined;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)));
    fetchMock.mockResolvedValueOnce({ results: [], nextCursor: null });
    const { rerender } = render(show("old"));
    await tick(300);
    const signal = fetchMock.mock.calls[0][1]?.signal;
    rerender(show("new"));
    expect(signal?.aborted).toBe(true);
    await tick(300);
    answerFirst({ results: [result("m1", "old")], nextCursor: null });
    await tick(0);
    expect(screen.getByRole("status")).toHaveTextContent("No messages found");
    expect(screen.queryByText("Product Room")).toBeNull();
  });

  it("offers another try after an error, and more results when there are some", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    render(show("tea"));
    await tick(300);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not search");
    fetchMock.mockResolvedValueOnce({ results: [result("m1", "tea")], nextCursor: "9_x" });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await tick(300);
    fetchMock.mockResolvedValueOnce({ results: [result("m2", "more tea")], nextCursor: null });
    fireEvent.click(screen.getByRole("button", { name: "Show more messages" }));
    await tick(0);
    expect(fetchMock.mock.lastCall?.[0]).toContain("cursor=9_x");
    expect(screen.getAllByText("Product Room")).toHaveLength(2);
    expect(screen.queryByText("Show more messages")).toBeNull();
  });

  it("does not search for one letter or an overlong text", async () => {
    const { container, rerender } = render(show("a"));
    expect(container).toBeEmptyDOMElement();
    rerender(show("a".repeat(101)));
    await tick(1000);
    expect(screen.getByRole("status")).toHaveTextContent("100 characters or fewer");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
