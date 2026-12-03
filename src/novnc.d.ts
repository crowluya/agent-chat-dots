declare module "@novnc/novnc" {
  export default class RFB extends EventTarget {
    constructor(
      target: HTMLElement,
      url: string | WebSocket,
      options?: { credentials?: { username?: string; password?: string } },
    );
    viewOnly: boolean;
    scaleViewport: boolean;
    resizeSession: boolean;
    qualityLevel: number;
    compressionLevel: number;
    background: string;
    // Narrow adapter surface for the pinned noVNC 1.7.0 implementation.
    protected _fbWidth: number;
    protected _fbHeight: number;
    protected _supportsSetDesktopSize: boolean;
    protected _pendingRemoteResize: boolean;
    protected _screenID: number;
    protected _screenFlags: number;
    protected _rfbConnectionState: string;
    protected _FBU: { x: number; y: number };
    protected _sock: unknown;
    protected _keyboard: { ungrab(): void };
    protected _mouseButtonMask: number;
    protected _mousePos: { x?: number; y?: number };
    protected _sendMouse(x: number, y: number, mask: number): void;
    protected _display: { scale: number };
    protected _resize(width: number, height: number): void;
    protected _handleExtendedDesktopSize(): boolean;
    protected _updateScale(): void;
    protected _fixScrollbars(): void;
    static messages: {
      setDesktopSize(
        sock: unknown,
        width: number,
        height: number,
        id: number,
        flags: number,
      ): void;
    };
    disconnect(): void;
    focus(): void;
    blur(): void;
    sendCredentials(credentials: {
      username?: string;
      password?: string;
    }): void;
    sendCtrlAltDel(): void;
  }
}
