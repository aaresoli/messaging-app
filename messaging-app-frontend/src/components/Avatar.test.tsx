import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Avatar } from "./Avatar";

describe("Avatar", () => {
  it("renders initials when a user has no uploaded avatar", () => {
    render(<Avatar user={{ firstName: "Alex", lastName: "Reed" }} />);

    expect(screen.getByText("AR")).toBeInTheDocument();
  });
});
