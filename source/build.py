import re
r=lambda f:open(f,encoding='utf8').read()
b='npm/package/legacy/build/'
nomap=lambda s:re.sub(r'//# sourceMappingURL.*','',s)
libs='<script>'+nomap(r(b+'pdf.min.js'))+'</script>\n<script>'+nomap(r(b+'pdf.worker.min.js'))+'</script>'
app=r('src/app.js').replace('/*TEMPLATE*/null',r('src/template.json'))
h=r('src/page.html').replace('<!--LIBS-->',libs).replace('/*CORE*/',r('src/core.js')).replace('/*APP*/',app)
open('scantron-grader.html','w',encoding='utf8').write(h);print(len(h))
