// Runs in the page's own JavaScript world, only while desktop mode is on, so
// scripts see the same desktop browser that the request headers describe.
(() => {
  const realUserAgent = navigator.userAgent;
  const version = /Chrome\/(\d+)/.exec(realUserAgent);
  if (!version || !/Android|Mobile/.test(realUserAgent)) {
    return;
  }
  const userAgent = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version[1]}.0.0.0 Safari/537.36`;

  const override = (name, value) => {
    try {
      Object.defineProperty(Navigator.prototype, name, {
        configurable: true,
        enumerable: true,
        get: () => value
      });
    } catch (_) {
      // Leave the real value if the page has locked it.
    }
  };

  override("userAgent", userAgent);
  override("appVersion", userAgent.replace(/^Mozilla\//, ""));
  override("platform", "Linux x86_64");

  const real = navigator.userAgentData;
  if (real) {
    const desktop = { mobile: false, platform: "Linux" };
    override("userAgentData", {
      brands: real.brands,
      ...desktop,
      toJSON: () => ({ brands: real.brands, ...desktop }),
      getHighEntropyValues: (hints) =>
        real.getHighEntropyValues(hints).then((values) => ({
          ...values,
          ...desktop,
          model: "",
          platformVersion: ""
        }))
    });
  }
})();
