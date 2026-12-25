# Endringslogg

## 2026.12.25.1944 – PRØVEVERSJON (gren prove/videotilbakemeldinger)

- **🎬 Vis antall videotilbakemeldinger** (av som standard): teller videoer lærere har spilt inn i kommentarfeltet i SpeedGrader. Elevers egne videoer, lyd og tekst teller ikke.
- **Minst per elev i semesteret**: læreren setter tallet selv, per fag (`videoMinst`, bare minstetallet lagres). 🎬 står i en lys mynt i tittelfeltet, radene viser bare tallet, dempet når grensen er nådd.
- Følger 5-minuttersoppdateringen: `include[]=submission_comments` på samme henting, bare når knappen er på.
- Er hentingen ufullstendig, står forrige tall; ingen tall vises før en hel henting er gjort.
- Vises bare i celle og hovervindu – aldri i PNG-kortet eller kopitekstene.
- Test: `test/kjor.sh` (oppdiktede elever).

---

## 2026.10.20 – 2026-10-20

### 🏷️ Differensieringstagger (fusjonsklassane)
- **Berre det eleven er tildelt** — prikkane over og under grunnlinja viser no berre oppgåver eleven faktisk har tildelt (tag, namneliste eller «Alle»), henta frå Canvas si eiga elevvising av modulane. Før vart det andre sporet sine oppgåver teikna hos alle
- **Eleven sin eigen frist** — oppgåver med frist berre på tag-rada i «Tildel til» (når «Alle» er fjerna) får no prikk. Før vart dei hoppa over
- **Spor-rad i hovervindauget** — «Spor: 👀 🔷 · 📝 🟦 · 📚 🟦 · 💬 🔷» viser eleven sine taggar per område. «–» = manglar tag, to ikon = to taggar i same område
- **Fullført-teljinga** tel berre oppgåver eleven er tildelt, så elevar ikkje vert trekte for oppgåver frå det andre sporet når fristane passerer

### 🎨 Design
- **Større prikkar og søyler** — sirkel, diamant og firkant er no lette å skilje (radius 4, søyle 12)

### 🔒 Personvern
- **Elevdata berre i minnet** — inga lagring av elevdata på disk; gamle cachar vert vaska ved oppdatering

---

## 2026.6.6 – 2026-06-06

### 🎨 Design
- **Shimmer-laster** — den loddrett streken under kolonnelasting er erstatta med eit mjukt lysrefleks som glid over tittelboksen. Diskret og roleg, særleg ved skjermdeling
- **Sortering deaktivert** — tittelen i kolonnehovudet er ikkje lenger klikkbar. Utilsikta sortering er no umogleg

---

## Tidlegare versjonar

Utvidelsen var i aktiv utvikling frå 2025. Endringslogg vart ikkje ført systematisk før juni 2026.
