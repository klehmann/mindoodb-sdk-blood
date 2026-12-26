#!/usr/bin/env python3
"""The licences of what is built into the library, for THIRD-PARTY.txt beside it: notices.py RUST_TARGET"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE / '.core/sdks'))
sys.dont_write_bytecode = True
import notices

notices.ROOT = HERE / 'mdb-c'
text = notices.notices('mdb-c', sys.argv[1:])
assert 'SQLCipher' in text or 'ZETETIC' in text.upper(), 'the licence of SQLCipher is missing'
print(text, end='')
