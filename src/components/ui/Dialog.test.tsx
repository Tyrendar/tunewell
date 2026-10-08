// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ConfirmDialog, PromptDialog } from "./Dialog";

afterEach(cleanup);

function OpenButton({ children }: { children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      {open && children(() => setOpen(false))}
    </>
  );
}

describe("dialogs", () => {
  it("open with focus inside; Escape closes and focus returns to where it was", () => {
    render(
      <OpenButton>
        {(close) => <PromptDialog title="New playlist" label="Name" confirmLabel="Create" onSubmit={() => {}} onClose={close} />}
      </OpenButton>,
    );
    const opener = screen.getByRole("button", { name: "Open" });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole("dialog", { name: "New playlist" }).getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("Name"));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("Tab stays inside the dialog, both ways", () => {
    render(<PromptDialog title="Rename" label="Name" confirmLabel="Save" onSubmit={() => {}} onClose={() => {}} />);
    const dialog = screen.getByRole("dialog");
    const input = screen.getByLabelText("Name");
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(input); // wrapped from the last to the first
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(save); // and back
  });

  it("an empty name is refused with a message; a name is trimmed and submitted", async () => {
    const submitted: string[] = [];
    let closed = false;
    render(
      <PromptDialog title="New playlist" label="Name" confirmLabel="Create" onSubmit={(v) => void submitted.push(v)} onClose={() => (closed = true)} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.getByRole("alert").textContent).toContain("enter a name");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "  Road trip  " } });
    expect(screen.queryByRole("alert")).toBeNull(); // the message clears as you type
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(closed).toBe(true));
    expect(submitted).toEqual(["Road trip"]);
  });

  it("a failed submit keeps the dialog open and shows why", async () => {
    let closed = false;
    render(
      <PromptDialog
        title="New playlist"
        label="Name"
        confirmLabel="Create"
        onSubmit={async () => {
          throw new Error("database is locked");
        }}
        onClose={() => (closed = true)}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Gym" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("database is locked"));
    expect(closed).toBe(false);
  });

  it("confirm: Cancel does nothing; the action closes and confirms; clicking outside closes", () => {
    const log: string[] = [];
    const { unmount } = render(
      <ConfirmDialog title="Delete playlist?" message="Gone for good." confirmLabel="Delete" onConfirm={() => log.push("confirm")} onClose={() => log.push("close")} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(log).toEqual(["close", "close", "confirm"]);
    fireEvent.pointerDown(screen.getByRole("dialog").parentElement!); // the dimmed backdrop
    expect(log).toEqual(["close", "close", "confirm", "close"]);
    unmount();
  });
});
