/** "Chrome on Windows", from what the browser says about itself. `touch`: an iPad says it is a Mac. */
export function deviceName(userAgent: string, touch = false) {
  const has = (r: RegExp) => r.test(userAgent);
  const system = has(/iPhone/) ? "iPhone" : has(/iPad/) || (touch && has(/Macintosh/)) ? "iPad" : has(/Android/) ? "Android" : has(/Windows/) ? "Windows" : has(/CrOS/) ? "ChromeOS" : has(/Macintosh|Mac OS X/) ? "Mac" : has(/Linux/) ? "Linux" : null;
  const browser = has(/Edg(?:A|iOS)?\//) ? "Edge" : has(/OPR\//) ? "Opera" : has(/SamsungBrowser\//) ? "Samsung Internet" : has(/Firefox\/|FxiOS\//) ? "Firefox" : has(/Chrome\/|CriOS\//) ? "Chrome" : has(/Safari\/|AppleWebKit\//) ? "Safari" : null;
  if (!system && !browser) return "Unknown device";
  // On an iPhone it is the app on the home screen, whatever browser put it there.
  if (system === "iPhone" || system === "iPad" || !browser) return system ?? browser!;
  return system ? `${browser} on ${system}` : browser;
}
