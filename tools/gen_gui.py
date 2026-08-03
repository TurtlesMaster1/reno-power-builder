#!/usr/bin/env python3
"""
Live progress window for Reno Power Builder asset generation.
Runs the full batch via genassets.generate_item() in a worker thread and
shows per-asset status, timing, a progress bar, and thumbnails as each
finishes. Tkinter (ships with Python) + PIL.

  python gen_gui.py            # all assets
  python gen_gui.py tiles      # tiles + city blocks only
  python gen_gui.py buildings  # buildings only
"""
import os, sys, time, queue, threading
import tkinter as tk
from tkinter import ttk
from PIL import Image, ImageTk

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import genassets as G

BG, PANEL, LINE, TEXT, DIM, GOLD, GREEN, RED = (
    "#0e1320", "#161d2e", "#2a3650", "#e8edf6", "#8c9bb5", "#ffd96b", "#46d98a", "#ff5d6c")
GROUPS = [("Ground tiles", "tile"), ("City blocks", "urban"), ("Buildings", "bld")]


class GenGUI:
    def __init__(self, root, mode="all"):
        self.root = root
        self.items = G.worklist(mode)
        self.q = queue.Queue()
        self.thumbs = {}
        self.idx_iid = {}
        self.done = 0
        self.finished = False
        self.start_t = time.time()

        root.title("Reno Power Builder — Asset Generation")
        root.configure(bg=BG)
        root.geometry("540x660")
        self._build_ui()
        self._populate()
        threading.Thread(target=self._worker, daemon=True).start()
        root.after(150, self._poll)

    # ---------- UI ----------
    def _build_ui(self):
        head = tk.Frame(self.root, bg=BG)
        head.pack(fill="x", padx=14, pady=(14, 6))
        tk.Label(head, text="⚡ Asset Generation", bg=BG, fg=GOLD,
                 font=("Segoe UI", 15, "bold")).pack(anchor="w")
        self.status = tk.Label(head, text="starting…", bg=BG, fg=DIM, font=("Segoe UI", 10))
        self.status.pack(anchor="w", pady=(2, 8))

        style = ttk.Style(self.root)
        try: style.theme_use("clam")
        except Exception: pass
        style.configure("g.Horizontal.TProgressbar", troughcolor=PANEL,
                        background=GREEN, bordercolor=PANEL, lightcolor=GREEN, darkcolor=GREEN)
        self.bar = ttk.Progressbar(head, style="g.Horizontal.TProgressbar",
                                   maximum=len(self.items), length=500)
        self.bar.pack(fill="x")

        style.configure("Treeview", background=PANEL, fieldbackground=PANEL, foreground=TEXT,
                        rowheight=34, borderwidth=0, font=("Segoe UI", 10))
        style.configure("Treeview.Heading", background=BG, foreground=DIM,
                        relief="flat", font=("Segoe UI", 9, "bold"))
        style.map("Treeview", background=[("selected", "#243049")])

        wrap = tk.Frame(self.root, bg=BG)
        wrap.pack(fill="both", expand=True, padx=14, pady=(4, 14))
        self.tree = ttk.Treeview(wrap, columns=("status", "time"), selectmode="none")
        self.tree.heading("#0", text="Asset")
        self.tree.heading("status", text="Status")
        self.tree.heading("time", text="Time")
        self.tree.column("#0", width=300, anchor="w")
        self.tree.column("status", width=150, anchor="w")
        self.tree.column("time", width=60, anchor="e")
        sb = ttk.Scrollbar(wrap, orient="vertical", command=self.tree.yview)
        self.tree.configure(yscrollcommand=sb.set)
        self.tree.pack(side="left", fill="both", expand=True)
        sb.pack(side="right", fill="y")
        self.tree.tag_configure("pending", foreground=DIM)
        self.tree.tag_configure("run", foreground=GOLD)
        self.tree.tag_configure("ok", foreground=GREEN)
        self.tree.tag_configure("err", foreground=RED)
        self.tree.tag_configure("group", foreground=TEXT)

    def _populate(self):
        parents = {}
        for label, kind in GROUPS:
            if any(k == kind for k, _ in self.items):
                parents[kind] = self.tree.insert("", "end", text=label, open=True, tags=("group",))
        for i, (kind, key) in enumerate(self.items):
            iid = self.tree.insert(parents[kind], "end", text="   " + key,
                                   values=("· pending", ""), tags=("pending",))
            self.idx_iid[i] = iid

    # ---------- worker ----------
    def _worker(self):
        for i, (kind, key) in enumerate(self.items):
            self.q.put(("start", i))
            try:
                path, secs = G.generate_item(kind, key)
                self.q.put(("done", i, path, secs))
            except Exception as e:
                self.q.put(("err", i, str(e)[:60]))
        self.q.put(("finish",))

    # ---------- poll / update ----------
    def _poll(self):
        try:
            while True:
                self._handle(self.q.get_nowait())
        except queue.Empty:
            pass
        el = int(time.time() - self.start_t)
        avg = (el / self.done) if self.done else 0
        left = (len(self.items) - self.done) * avg
        tail = f"  •  ~{int(left//60)}:{int(left%60):02d} left" if (self.done and not self.finished) else ""
        head = "✅ complete" if self.finished else f"{self.done}/{len(self.items)} done"
        self.status.config(
            text=f"{head}  •  {el//60}:{el%60:02d} elapsed  •  model {G.MODEL}{tail}",
            fg=GREEN if self.finished else DIM)
        self.root.after(250, self._poll)

    def _handle(self, ev):
        if ev[0] == "start":
            iid = self.idx_iid[ev[1]]
            self.tree.set(iid, "status", "⏳ generating…")
            self.tree.item(iid, tags=("run",))
            self.tree.see(iid)
        elif ev[0] == "done":
            i, path, secs = ev[1], ev[2], ev[3]
            iid = self.idx_iid[i]
            th = self._thumb(path)
            if th:
                self.thumbs[iid] = th
                self.tree.item(iid, image=th)
            self.tree.set(iid, "status", "✓ done")
            self.tree.set(iid, "time", f"{secs:.0f}s")
            self.tree.item(iid, tags=("ok",))
            self.done += 1
            self.bar["value"] = self.done
        elif ev[0] == "err":
            iid = self.idx_iid[ev[1]]
            self.tree.set(iid, "status", "✗ " + ev[2])
            self.tree.item(iid, tags=("err",))
            self.done += 1
            self.bar["value"] = self.done
        elif ev[0] == "finish":
            self.finished = True

    def _thumb(self, path, sz=30):
        try:
            im = Image.open(path).convert("RGBA")
            im.thumbnail((sz, sz))
            bg = Image.new("RGBA", (sz, sz), (30, 38, 56, 255))
            bg.alpha_composite(im, ((sz - im.width) // 2, (sz - im.height) // 2))
            return ImageTk.PhotoImage(bg)
        except Exception:
            return None


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "all"
    root = tk.Tk()
    GenGUI(root, mode)
    root.mainloop()
