// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { audioFx } from "../audio/audioFx";
import { eqStore, EQ_DEFAULTS } from "../audio/eqStore";
import { SIMPLE_PRESETS } from "../audio/eqPresets";
import { EqualizerView } from "./EqualizerView";

// Rust is faked: the save starts empty and every save is recorded.
const saved: unknown[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: Record<string, unknown>) => {
    if (command === "state_set") saved.push(args.value);
    return null;
  }),
}));

const sent = () => audioFx.get();

beforeEach(() => {
  act(() => {
    eqStore.setAdvanced(0, []);
    eqStore.setGains(SIMPLE_PRESETS[0].gains);
    eqStore.setMode("simple");
    eqStore.setEnabled(false);
  });
});
afterEach(() => {
  cleanup();
  saved.length = 0;
});

describe("equalizer page", () => {
  it("switching it on sends the simple EQ to the audio engine; a preset sets the sliders", async () => {
    render(<EqualizerView />);
    expect(sent().eqEnabled).toBe(false);
    fireEvent.click(screen.getByRole("switch", { name: "Equalizer on" }));
    expect(sent()).toMatchObject({ eqEnabled: true, limiter: true });

    fireEvent.click(screen.getByRole("button", { name: "Bass boost" }));
    expect(screen.getByRole("button", { name: "Bass boost" }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByRole("slider", { name: "31 Hz" }) as HTMLInputElement).value).toBe("6");
    expect(sent().bands[0]).toMatchObject({ freq: 31, gainDb: 6, enabled: true });
    expect(sent().preampDb).toBeLessThan(-5); // lowered so the boost doesn't distort

    fireEvent.change(screen.getByRole("slider", { name: "1k Hz" }), { target: { value: "3" } });
    expect(sent().bands[5].gainDb).toBe(3);
    expect(screen.getByText(/Custom\./)).toBeTruthy();
    eqStore.flush();
    expect(saved.at(-1)).toMatchObject({ enabled: true, gains: [6, 5, 4, 2, 0.5, 3, 0, 0, 0, 0] });
  });

  it("advanced: add a band, edit it by typing, and the engine follows", () => {
    render(<EqualizerView />);
    fireEvent.click(screen.getByRole("switch", { name: "Equalizer on" }));
    fireEvent.click(screen.getByRole("radio", { name: "Advanced" }));
    expect(screen.getByText(/No bands yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Add band/ }));
    const bands = screen.getByRole("list", { name: "Bands" });
    const gain = within(bands).getByRole("textbox", { name: "Band 1 gain" }) as HTMLInputElement;
    fireEvent.change(gain, { target: { value: "4,5" } });
    fireEvent.blur(gain);
    expect(sent().bands).toEqual([expect.objectContaining({ type: "peaking", freq: 1000, gainDb: 4.5 })]);

    fireEvent.change(within(bands).getByLabelText("Band 1 channel"), { target: { value: "right" } });
    expect(sent().bands[0].channel).toBe("right");
    fireEvent.click(screen.getByRole("button", { name: "Auto" }));
    expect(sent().preampDb).toBeCloseTo(-4.5, 1);

    fireEvent.click(screen.getByRole("button", { name: "Remove band 1" }));
    expect(sent().bands).toEqual([]);
  });

  it("advanced: imports Equalizer APO text and says what it couldn't use", () => {
    render(<EqualizerView />);
    fireEvent.click(screen.getByRole("radio", { name: "Advanced" }));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "Preamp: -3 dB\nFilter 1: ON PK Fc 200 Hz Gain 2 dB Q 1\nFilter 2: ON BP Fc 60 Hz Q 2" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Import" }));
    expect(within(dialog).getByRole("alert").textContent).toMatch(/BP/);
    expect(eqStore.getState()).toMatchObject({ preampDb: -3, bands: [expect.objectContaining({ freq: 200, gainDb: 2 })] });
    // Off: the settings are kept, but nothing is processed.
    expect(sent().eqEnabled).toBe(false);
  });

  it("starts with the defaults when nothing was saved", async () => {
    expect(EQ_DEFAULTS.enabled).toBe(false);
    await eqStore.load();
    expect(eqStore.getState().enabled).toBe(false);
  });
});
