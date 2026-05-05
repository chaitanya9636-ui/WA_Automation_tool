# -*- mode: python ; coding: utf-8 -*-
# ✅ FIXED: chromedriver.exe now bundled inside local_sender.exe

a = Analysis(
    ['local_sender.py'],
    pathex=[],
    binaries=[
        # ✅ Bundle chromedriver.exe inside the exe (extracted to _MEIPASS at runtime)
        ('chromedriver.exe', '.'),
    ],
    datas=[],
    hiddenimports=[
        'flask',
        'flask_cors',
        'selenium',
        'requests',
        'openpyxl',
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='local_sender',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,   # ← True வேண்டும் — logs காட்டும்
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
