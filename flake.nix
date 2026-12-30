{
  description = "sleep-inbox: a web inbox for Sleep's provisional memory";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/23bf3288d87fd6d46b0f2ef6e7050b770839f5d6";
    # Sleep's own release tree, which the gateway's tests run against.
    sleep = {
      url = "github:aydinnyunus/sleep/v0.8.29";
      flake = false;
    };
  };

  outputs =
    { nixpkgs, sleep, ... }:
    let
      systems = [
        "aarch64-darwin"
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAll = nixpkgs.lib.genAttrs systems;
    in
    {
      # The development shell: the interpreter the gateway and its tests run
      # under, Node for the page, and nixpkgs' Playwright browsers, whose
      # driver version web/package.json's @playwright/test must equal.
      devShells = forAll (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          python = pkgs.python314.withPackages (
            p: with p; [
              aiohttp
              pytest
            ]
          );
        in
        {
          default = pkgs.mkShellNoCC {
            packages = [
              python
              pkgs.nodejs_22
            ];
            PLAYWRIGHT_BROWSERS_PATH = pkgs.playwright-driver.browsers;
            PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
            SLEEP_INBOX_PLAYWRIGHT_DRIVER = pkgs.playwright-driver.version;
            SLEEP_INBOX_PYTHON = "${python}/bin/python";
            # The directory that holds sleepkit/. Point it at another Sleep
            # tree to run the suite against that one.
            SLEEP_INBOX_SLEEPKIT = "${sleep}";
          };
        }
      );
    };
}
