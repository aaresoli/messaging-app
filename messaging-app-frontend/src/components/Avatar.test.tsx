import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Avatar, optimizeMediaUrl } from "./Avatar";

describe("Avatar", () => {
  it("renders initials when a user has no uploaded avatar", () => {
    render(<Avatar user={{ firstName: "Alex", lastName: "Reed" }} />);

    expect(screen.getByText("AR")).toBeInTheDocument();
  });

  it("requests a scaled Cloudinary avatar URL when user has a Cloudinary avatar", () => {
    render(
      <Avatar
        size="sm"
        user={{
          firstName: "Alex",
          lastName: "Reed",
          avatar: "https://res.cloudinary.com/demo/image/upload/v1700/avatars/alex.jpg",
        }}
      />,
    );

    const img = screen.getByRole("img", { name: "Alex Reed" });
    expect(img).toHaveAttribute(
      "src",
      "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,w_72,h_72,c_fill,g_face/v1700/avatars/alex.jpg",
    );
  });
});

describe("optimizeMediaUrl", () => {
  it("adds f_auto,q_auto,w_<width>,c_limit for Cloudinary image previews without height", () => {
    expect(
      optimizeMediaUrl(
        "https://res.cloudinary.com/demo/image/upload/v1700/chats/photo.png",
        640,
      ),
    ).toBe(
      "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,w_640,c_limit/v1700/chats/photo.png",
    );
  });

  it("adds face-cropped square transforms when width and height are provided", () => {
    expect(
      optimizeMediaUrl(
        "https://res.cloudinary.com/demo/image/upload/folder/avatar.webp",
        88,
        88,
      ),
    ).toBe(
      "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,w_88,h_88,c_fill,g_face/folder/avatar.webp",
    );
  });

  it("does not double-transform already optimized Cloudinary URLs", () => {
    const transformed =
      "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,w_128/v1/a.jpg";
    expect(optimizeMediaUrl(transformed, 88, 88)).toBe(transformed);
  });

  it("leaves non-Cloudinary, blob, and data URLs untouched", () => {
    expect(optimizeMediaUrl("blob:https://app.test/1234", 640)).toBe(
      "blob:https://app.test/1234",
    );
    expect(optimizeMediaUrl("data:image/png;base64,AAAA", 88, 88)).toBe(
      "data:image/png;base64,AAAA",
    );
    expect(optimizeMediaUrl("https://example.com/image/upload/a.jpg", 640)).toBe(
      "https://example.com/image/upload/a.jpg",
    );
  });
});
