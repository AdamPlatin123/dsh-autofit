# Autofit · Plugin trials and repairs

Check a plugin before changing your DSH setup. Autofit tries a specific version in a temporary profile and reports installation, host startup and web client loading separately.

## Get started

1. Open **Autofit** on the Plugins page and pick a trusted catalog entry, or enter a package and version from the Add menu.
2. Choose **Check only** to inspect the result first. Choose the autofix installation action when you want to install. An installed plugin's details also show its background installation check when available.
3. For recognized problems such as older bundle patch syntax, Autofit repairs a copy and tries it again. It preserves version requirements. Review the diff before installing a model-assisted repair.

If Custom plugin indexes is enabled in DSH, Autofit can use your configured sources. Trust only indexes you recognize. DSH Discover keeps its own installation and confirmation flow.

## Before a DSH upgrade

Run `dsh-autofit compat --profile <directory> --dsh <current>,<target>` to compare declared requirements offline. This reads local manifests without running plugin code.

## What runs

- Trials may download dependencies. Loading a plugin runs its code locally with system access. A temporary profile is not a security sandbox. Try only trusted plugins.
- Background checks cover installation only. Set `DSH_AUTOFIT_BACKGROUND=off` to disable them. A web client needs an available browser for a full trial.
- Model-assisted repairs can send diagnostics and source excerpts to the configured DSH model provider and may incur usage charges. Changes stay in a separate copy.

[Documentation and support](https://github.com/AdamPlatin123/dsh-autofit)
