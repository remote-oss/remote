# Installing Windows Subsystem for Linux

The WSL extension connects to a Linux distribution that runs in Windows Subsystem for Linux (WSL). It needs WSL to be
installed on the machine. When it is not, a connect command shows the error "Windows Subsystem for Linux not
detected" with a button that opens this page.

## Install WSL

1. Open a terminal as an administrator: search for PowerShell, then choose "Run as administrator".
2. Run:

   ```
   wsl.exe --install
   ```

   This turns on the Windows features WSL needs and installs a Linux distribution. To install WSL without a
   distribution, run `wsl.exe --install --no-distribution`, and add a distribution later with
   `wsl.exe --install <name>` (`wsl.exe --list --online` lists the names).
3. Restart Windows if it asks you to.
4. Open the distribution once from the Start menu to create its user, then connect again from the editor.

The extension's own "Install Now" button runs the same `wsl.exe --install` after Windows asks for your approval.
If you decline that prompt, nothing is installed.

## Check that it worked

Run `wsl.exe --status` and `wsl.exe --list --verbose` in a terminal. The first prints the default version of WSL;
the second lists the installed distributions with their state and version.
