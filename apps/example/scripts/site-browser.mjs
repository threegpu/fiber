// Pointer input and compositor capture need a native window that contains the
// emulated viewport. A previous phone case must not leave a tiny desktop window.
export async function setSiteViewport(page, viewport) {
  const cdp = await page.createCDPSession();
  try {
    const { windowId } = await cdp.send("Browser.getWindowForTarget");
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    // Measure the browser UI with device emulation cleared, rather than treating
    // the previous emulated page size as the native content size.
    await page.setViewport(null);
    const chrome = await page.evaluate(() => ({
      width: outerWidth - innerWidth,
      height: outerHeight - innerHeight,
    }));
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: {
      width: viewport.width + chrome.width,
      height: viewport.height + chrome.height,
    } });
    await page.setViewport(viewport);
  } finally {
    await cdp.detach();
  }
}

// Wait for the application draw, submitted GPU work, and subsequent compositor
// frames. Use only while the application is visible; never wake a hidden canvas.
export async function completedSiteFrame(page, deviceName) {
  await page.evaluate(async name => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await frame(); await frame();
    const device = window[name];
    if (!device?.queue) throw Error("The real WebGPU device must be observed before measuring");
    await device.queue.onSubmittedWorkDone();
    await frame(); await frame();
  }, deviceName);
}
