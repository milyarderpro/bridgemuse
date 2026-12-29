from pathlib import Path
import sqlite3, tempfile, os
with tempfile.TemporaryDirectory(dir=os.environ['TMPDIR']) as tmp:
    folder=Path(tmp); db=folder/'test.db'; targets={('M1',11):'A',('M1',12):'B',('M2',11):'C'}
    con=sqlite3.connect(db);con.execute('create table jobs(bot,topic,msg,source,status,primary key(bot,topic,msg))')
    for _ in range(2):
        for bot,topic in targets:
            con.execute("insert or ignore into jobs values(?,?,1,?,'pending')",(bot,topic,'forest.csv' if topic==12 else '../004-media/sailboat.webp' if bot=='M1' else '../004-media/sailboat.mp4'))
    con.commit();con.close()
    def deliver():
        con=sqlite3.connect(db)
        for bot,topic,msg,src in con.execute("select bot,topic,msg,source from jobs where status='pending' order by topic desc").fetchall():
            dst=folder/('sink-'+targets[bot,topic]);dst.write_bytes(Path(src).read_bytes());con.execute("update jobs set status='done' where bot=? and topic=? and msg=?",(bot,topic,msg));con.commit()
        con.close()
    original=folder;folder=original/'missing'
    try:deliver()
    except FileNotFoundError: print('first failed: sink missing')
    else:raise AssertionError()
    folder=original/'sink';folder.mkdir();deliver(); times=[p.stat().st_mtime_ns for p in sorted(folder.iterdir())];deliver();assert times==[p.stat().st_mtime_ns for p in sorted(folder.iterdir())]
    for key,src in zip('ABC',['../004-media/sailboat.webp','forest.csv','../004-media/sailboat.mp4']):assert (folder/('sink-'+key)).read_bytes()==Path(src).read_bytes()
    print('verified destinations',len(times))
