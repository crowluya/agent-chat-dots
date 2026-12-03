import { t as translate } from "./i18n.ts";
import RFB from "@novnc/novnc";

export type DesktopState = {
  width: number;
  height: number;
  canResize: boolean;
};
export type DisplayScale = "fit" | "1" | "0.75" | "0.5";

// noVNC's public API only resizes to the browser viewport. Keep the small,
// version-pinned extension here so explicit presets never follow window size.
export default class DesktopClient extends RFB {
  private localScale: number | null = null;

  setInteractionEnabled(enabled: boolean) {
    if (!enabled && !this.viewOnly) {
      // noVNC sets viewOnly before ungrabbing, which suppresses its key-up
      // packets. Release input first so hiding a desktop cannot leave keys or
      // a mouse button held down on the remote machine.
      this._keyboard.ungrab();
      if (this._mouseButtonMask) {
        this._sendMouse(this._mousePos.x || 0, this._mousePos.y || 0, 0);
        this._mouseButtonMask = 0;
      }
    }
    this.viewOnly = !enabled;
    if (!enabled) this.blur();
  }

  get desktopState(): DesktopState {
    return {
      width: this._fbWidth,
      height: this._fbHeight,
      canResize: this._supportsSetDesktopSize,
    };
  }

  setDisplayScale(value: DisplayScale) {
    this.localScale = value === "fit" ? null : Number(value);
    this.scaleViewport = value === "fit";
  }

  protected _updateScale() {
    super._updateScale();
    if (this.localScale != null) {
      this._display.scale = this.localScale;
      this._fixScrollbars();
    }
  }

  protected _resize(width: number, height: number) {
    super._resize(width, height);
    this.dispatchEvent(
      new CustomEvent("desktopstate", { detail: this.desktopState }),
    );
  }

  protected _handleExtendedDesktopSize() {
    const handled = super._handleExtendedDesktopSize();
    if (handled) {
      this.dispatchEvent(
        new CustomEvent("desktopstate", { detail: this.desktopState }),
      );
      if (this._FBU.x === 1)
        this.dispatchEvent(
          new CustomEvent("resolutionresult", {
            detail: { accepted: this._FBU.y === 0, ...this.desktopState },
          }),
        );
    }
    return handled;
  }

  requestResolution(width: number, height: number) {
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 320 ||
      width > 3840 ||
      height < 200 ||
      height > 2160
    )
      throw Error(translate("分辨率超出支持范围。"));
    if (this._rfbConnectionState !== "connected")
      throw Error(translate("请先连接远程桌面。"));
    if (this.viewOnly)
      throw Error(translate("请先允许键鼠控制，再调整远端分辨率。"));
    if (!this._supportsSetDesktopSize)
      throw Error(translate("远端 VNC 服务尚未声明支持分辨率调整。"));
    if (this._pendingRemoteResize)
      throw Error(translate("正在等待上一次分辨率调整的确认。"));
    if (width === this._fbWidth && height === this._fbHeight) return false;
    this._pendingRemoteResize = true;
    try {
      RFB.messages.setDesktopSize(
        this._sock,
        width,
        height,
        this._screenID,
        this._screenFlags,
      );
    } catch (error) {
      this._pendingRemoteResize = false;
      throw error;
    }
    return true;
  }
}
