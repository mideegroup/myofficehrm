import { afterEach, describe, expect, it, vi } from "vitest";

import {
  connectNavigationPrompt,
  guardedLeave,
  hasUnsavedChanges,
  registerUnsavedChanges,
  subscribeUnsavedChanges,
} from "./navigation-guard";

/**
 * `guardedLeave` runs the leave, or hands it to the host's prompt while any
 * editor is dirty. "Is this actually a leave?" is the caller's job — the
 * react-router binding skips same-path destinations.
 */
describe("navigation guard", () => {
  const cleanups: (() => void)[] = [];
  const dirtyEditor = () => {
    const clean = registerUnsavedChanges();
    cleanups.push(clean);
    return clean;
  };
  const connect = () => {
    const prompt = vi.fn<(leave: () => void) => void>();
    cleanups.push(connectNavigationPrompt(prompt));
    return prompt;
  };

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  it("runs the leave immediately while nothing is unsaved", () => {
    const prompt = connect();
    const leave = vi.fn();
    guardedLeave(leave);
    expect(leave).toHaveBeenCalledTimes(1);
    expect(prompt).not.toHaveBeenCalled();
  });

  it("hands the leave to the prompt instead of running it while dirty", () => {
    const prompt = connect();
    dirtyEditor();
    const leave = vi.fn();
    guardedLeave(leave);
    expect(leave).not.toHaveBeenCalled();

    prompt.mock.calls[0]![0]();
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it("stays dirty until every editor is clean", () => {
    const first = dirtyEditor();
    const second = dirtyEditor();
    first();
    expect(hasUnsavedChanges()).toBe(true);
    /* Cleaning the same editor twice must not clean another one. */
    first();
    expect(hasUnsavedChanges()).toBe(true);
    second();
    expect(hasUnsavedChanges()).toBe(false);
  });

  it("tells subscribers when an editor turns dirty or clean", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeUnsavedChanges(listener);
    const clean = dirtyEditor();
    clean();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    dirtyEditor();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("a host that disconnects late does not remove its successor", () => {
    const disconnectFirst = connectNavigationPrompt(vi.fn());
    const second = connect();
    disconnectFirst();
    dirtyEditor();
    guardedLeave(vi.fn());
    expect(second).toHaveBeenCalledTimes(1);
  });
});
