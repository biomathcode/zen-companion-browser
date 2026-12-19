# Zen Companion Browser

Zen opens on a local breathing and check-in screen. Choose a breathing pattern and select **Breathe with me**. Check-in replies use local scripts. Messages live in the home view until you clear them or close the app.

## Workspace layout

- `packages/visi-kit/` contains the WebGL avatar, feelings graph and SmartSpectra affect bridge. The bridge estimates breath expansion from the chest or abdomen trace. Two similar measured cycles shift the palette toward calm. These colors describe the companion’s response.
- `apps/zen-browser/` contains the Electron shell. The trusted toolbar owns the camera stream. The main process checks consent, runs SmartSpectra and forwards recent measurements to the companion and drawer. External pages use a separate browsing session.
- **Companion** opens the breathing controls, readings, character, mood, motion and page appearance settings. Original pages show Visi in the open side panel. Glass modes show Visi behind the page.
- **Privacy and camera** controls camera access, automatic startup, diagnostics and local session summaries. All four start off. Use **Cmd/Ctrl+Shift+P** to stop the camera, **Cmd/Ctrl+L** to focus the address bar and **F6** to move between views.

## Setup & Commands

1. For camera sensing, set `PRESAGE_API_KEY` in the root `.env` file. Guided breathing and manual controls work without a key.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Build & test everything:
   ```bash
   npm run build
   npm test
   ```
4. Smoke-test `@smartspectra/node-sdk`:
   ```bash
   npm run smoke:spectra
   ```
5. Launch the Zen Companion Browser:
   ```bash
   npm run dev
   ```

## Page appearance

Choose **Companion → Appearance → Avatar behind pages** to show Visi through solid page backgrounds and panels. **Page tint** controls how much of Visi shows through. The browser uses a stronger tint when needed for contrast. Square cards get 14px corners. **Color tune this website** adjusts page and panel fills in this mode and leaves images and text alone.

Menus, dialogs, fixed overlays and image backgrounds can still cover Visi. Choose **Original page** to turn off the translucent surfaces and show Visi in the sidebar instead.

## Camera preview and readings

Open **Companion → Set up camera**, review the session permission and select **Agree and start camera**. Match your face and shoulders to the outline, keep your upper chest visible and stay still in even light. Closing the sidebar hides the preview. Use **Cmd/Ctrl+Shift+P** to stop capture.

The sidebar distinguishes missing rates from samples rejected by the stability and confidence checks. A chest visibility warning clears breathing readings while allowing a reliable pulse. If pulse stays blank, check the SDK logs for usage verification or model download failures.

After building, run `node scripts/check-rates.mjs --use-camera` for a native camera check of up to 60 seconds with pulse and breathing enabled. This opens the default camera and prints packet counts when both rates pass or the timer expires. It does not save video. The script exits unsuccessfully if either rate never passes the checks.
