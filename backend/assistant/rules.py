"""Reconeixement local de símptomes sobre la transcripció, pensat per al català parlat.

Es conserven alguns sinònims en castellà perquè se n'escapen en parlar.

Criteri: mai inventar. Un símptoma sense intensitat queda només «esmentat» i la persona en tria el
nivell; davant d'una negació dubtosa («no puc amb el cansament») tampoc no s'assigna cap valor.
"""

import re
import unicodedata

from backend.core.catalog import TERNARY_IDS


def normalize(text):
    """Minúscules, sense accents i amb espais simples."""
    text = unicodedata.normalize("NFKD", text.lower().replace("’", "'").replace("·", ""))
    return " ".join("".join(char for char in text if not unicodedata.combining(char)).split())


# Errors petits de transcripció: una lletra de diferència en paraules llargues de símptomes.
KEYWORDS = """cansada cansado cansats cansades cansament cansancio agotado agotada esgotat esgotada fatiga fiebre
formigueig formigueo hormigueo estressat estressada estresado estresada ansiedad ansietat debilidad debilitat
concentracio concentracion concentrar equilibri equilibrio medicacion medicacio infeccion infeccio calambres
rigidez rigidesa deprimit deprimido deprimida espasticitat espasticidad mobilitat movilidad sensibilitat
sensibilidad borroso borrosa urinaris urinarios dolores""".split()
# Paraules reals que s'hi assemblen i no s'han de tocar.
NOT_TYPOS = set("""casado casada casados cantado cantada cantat cantar cansino cansaba cansaban fatima
dolors estresar agitado agitada liebre abogado""".split())


def _one_edit(a, b):
    if abs(len(a) - len(b)) > 1:
        return False
    i = 0
    while i < min(len(a), len(b)) and a[i] == b[i]:
        i += 1
    return (a[i + 1:] == b[i + 1:] or a[i + 1:] == b[i:] or a[i:] == b[i + 1:]
            or (a[i:i + 2] == b[i:i + 2][::-1] and a[i + 2:] == b[i + 2:]))


def _fix_typos(text):
    def fix(match):
        word = match[0]
        if len(word) < 6 or word in KEYWORDS or word in NOT_TYPOS:
            return word
        return next((key for key in KEYWORDS if key[0] == word[0] and _one_edit(word, key)), word)

    return re.sub(r"[a-z]+", fix, text)


BODY = (r"cap|esquena|cames?|bracos?|coll|panxa|estomac|peus?|mans?|articulacions|musculs|genolls?|ronyons|cos|"
        r"cabeza|espalda|piernas?|brazos?|cuello|barriga|estomago|pies?|manos?|articulaciones|musculos|rodillas?|"
        r"rinones|cuerpo|lumbares|cervicales")
ARTICLE = r"(?:el|la|los|las|les|els|l'|en el|en la|a la|al)"
AMOUNT = r"(?:molt |mucho |bastant |bastante |una mica |un poco )?"
# Verbs de dificultat: «em costa caminar», «tinc problemes per concentrar-me».
HARD = (rf"(?:(?:em |me )?c(?:os|ues)ta {AMOUNT}(?:de )?|no (?:em puc|puc|me puedo|puedo|aconsegueixo|consigo|logro) |"
        rf"{AMOUNT}(?:problemes?|problemas?|dificultats?|dificultad(?:es)?) (?:per a|per|para|al|en|de) )")

# Cada expressió reconeix el nom del símptoma al catàleg i les maneres habituals de dir-ho.
TERMS = {
    "fatigue": r"cansad[oa]s?|cansats?|cansades|cansament|cansancio|fatiga|fatigad[oa]s?|fatigat|fatigada|"
               r"(?:sense|sin|falta d'|falta de) ?(?:energia|piles|pilas|gas)|agotamiento|esgotament|"
               r"no puc amb (?:la (?:meva )?anima|el (?:meu )?cos)|arrossegant[- ]me|m'arrossego|(?:fet|feta) caldo",
    "pain": rf"mal (?:de|d'|al|a la|a l') ?(?:{BODY})|"
            rf"(?:m'ha(?:n)? fet mal|me ha(?:n)? dolido|me duelen?|dolor(?:s|es)?)"
            rf"(?: (?:de |{ARTICLE} )?(?:{BODY})\b)?|"
            r"(?:em|m'|me) ?(?:fa|fan) (?:(?:molt|moltissim|una mica|un poc|un pel|bastant|forca|gens|gaire|tant|un) (?:de )?)?"
            r"mal\b(?! de )|"
            r"adolorit|adolorida|adolorid[oa]|doloris\w+|migranya|migrana|migranes|jaqueca|cefalea|"
            r"punxades?|pinchazos?|cap (?:que )?(?:m'|em )(?:esclata|peta)|(?:m'|em )(?:esclata|peta) el cap",
    "stress": r"atabalat|atabalada|atabalats|neguitos|neguitosa|neguit|estres|estressat|estressada|estresad[oa]|ansietat|ansiedad|nervios[oa]?s?|nervis|agobiad[oa]|"
              r"agobiat|agobiada|agobi|angoixa|angoixat|angoixada|angustia|angustiad[oa]|aclaparat|aclaparada",
    "concentration": rf"{HARD}?concentrar(?:-me|-se|me|se)?|concentracio|concentracion|boira mental|niebla mental|"
                     r"(?:cap espes|cabeza espesa)|despistat|despistada|despistad[oa]|distret|distreta|distraid[oa]|"
                     r"no (?:em )?(?:concentro|centro)|no em puc centrar|(?:em )?costa (?:molt )?(?:de )?centrar(?:-me)?|"
                     r"se me'n va el sant al cel|empanad[oa]|empanat|(?:estic|vaig) (?:molt )?(?:espes|espessa|emboirat|emboirada)",
    "weakness": r"debil(?:itat|idad|s|es)?|feble(?:s|sa)?|fluix(?:a|esa|edat)?|floj[oa]|flojera|"
                r"(?:sense|sin) (?:forc(?:a|es)|fuerzas?)|(?:no tinc|sense gens de) forc(?:a|es)|no tengo fuerzas?|"
                r"(?:em |me )?(?:fallen|flaquegen|fallan|flaquean) (?:les |las )?(?:cames|piernas|forces|fuerzas)|"
                r"(?:fan|fa) figa|no m'aguanten les cames|(?:les )?cames no m'aguanten|no m'aguanto (?:dret|dreta)|"
                r"cames (?:com )?(?:de drap|de goma|de mantega|de gelatina)",
    "sensory": r"formigueg\w+|adormit (?:els|les) (?:dits|mans|peus|cames|bracos)|"
               r"(?:m'ha|m'han) adormit|formigueig|formiguets?|formigueo|formigues|hormigueo|cosquilleo|entumeciment|entumecimiento|entumecid[oa]s?|"
               r"(?:se (?:me|m'|em) ?(?:adormen|adorm|duermen|duerme))|s'm'adorm\w*|"
               r"(?:mans|cames|peus|manos|piernas|pies) (?:adormid[ea]s|adormits|dormid[oa]s)|"
               r"no (?:em |me )?(?:noto|sento|siento) (?:les |las |els |los )?(?:mans|cames|peus|manos|piernas|pies|dits|dedos)|"
               r"alteracions? sensiti\w+|alteraciones sensiti\w+|sensibilitat|sensibilidad|calambrazos?|descarregues|"
               r"rampes electriques",
    "vision": r"(?:veig|veo|hi veig) (?:(?:tot|molt|muy|todo) )?(?:borros\w*|doble|malament|mal|entelat|terbol)|"
              r"vist[ao] (?:borros[oa]|doble|nublad[oa]|cansad[oa]|entelada|terbola|ennuvolada)|visio(?:n)?(?: (?:borrosa|doble))?|"
              r"no (?:hi )?veig be|no veo bien|"
              r"(?:problemes?|problemas?) (?:de|en|a|amb|con) (?:la |les |las )?(?:vista|visio|vision)",
    "mobility": rf"{HARD}(?:caminar|moure'm|moure|andar|moverme|pujar escales|subir escaleras)|"
                r"(?:perdo|he perdut|pierdo|he perdido) (?:l'|el )?equilibri\w*|equilibri|equilibrio|mobilitat|movilidad|"
                r"m'he caigut|he caigut|me he caido|he tenido una caida|coixejo|cojeo|ensopego|tropiezo|"
                r"arrossego (?:el peu|la cama|els peus)|arrastro (?:el pie|la pierna|los pies)|(?:vaig|camino) coix[ae]?|coixejant",
    "spasticity": r"rigid(?:esa|ez|a|o|as|os|es|s)?|espasmes?|espasmos?|espasticitat|espasticidad|rampes?|calambres?|"
                  r"agarrotad[oa]s?|agarrotament|agarrotamiento|(?:cames|muscles) (?:tibants|durs|dures|encarcarats)|"
                  r"(?:piernas|musculos) (?:tensos|tensas|durs|duras)|encarcara(?:t|da|ts|des)|enravena(?:t|da|ts|des)|"
                  r"enrampa(?:t|da|ts|des)",
    "urinary": r"pipi|fer pis|hacer pis|orina[rs]?|orino|pixar|mear|bufeta|vejiga|incontinencia|"
               r"(?:perdues|perdidas) (?:d'|de )orina|"
               r"(?:se me escapa|se m'escapa|em faig|me hago) (?:l'|la |el )?(?:orina|pis|pipi)|urinaris?|urinarios?",
    "infection": r"febre|febra|fiebre|febricula|decimes|infeccio|infeccion|constipat|constipada|constipado|refredat|"
                 r"refredada|resfriad[oa]|grip|gripe|covid|gastroenteritis|refredament|unes decines",
    "thermal_exposure": r"calor|calorada|xafogor|bochorno|fred|frio|temperatur\w+ extrem\w+",
    "medication_change": (
        r"(?:canvi\w*|cambi\w*|nova|nou|nueva|nuevo|deixat|dejado|comencat|empezado|pujat|subido|baixat|bajado)"
        r"\b[^,]{0,30}?\b(?:medicacio|medicacion|medicament\w*|medicamento\w*|pastill\w+|tractament|tratamiento|dosi|dosis)|"
        r"(?:medicacio|medicacion|medicament|medicamento|tractament|tratamiento|dosi|dosis) (?:nova|nou|nueva|nuevo)|"
        r"(?:medicacio|medicament\w*|tractament|dosi|pastilles)\b[^,]{0,25}?\b"
        r"(?:canviad[ae]s?|canviat|canviats|pujad[ae]|pujat|baixad[ae]|baixat|retirad\w+)"),
}
# Paraules que per si soles ja diuen que és intens.
INTENSE_TERMS = {
    "fatigue": r"esgotat|esgotada|esgotats|agotad[oa]s?|rendit|rendida|reventad[oa]|rebentat|rebentada|baldat|baldada|"
               r"molid[oa]|fet pols|feta pols|hech[oa] polvo|cansadisim[oa]s?|cansadissim\w*|matxacat|matxacada|cruixit|cruixida|"
               r"(?:estic|vaig) (?:ben )?(?:mort|morta|fos|fosa)(?! de\b)",
    "pain": r"doloriss?im\w*",
    "stress": r"(?:estressad|atabalad|angoixad|nervios|estresad|agobiad)iss?im\w*",
}
# Formes concretes: negar-les («no tinc mal de cap») no nega tot el símptoma.
PARTIAL = {
    "pain": rf"\b(?:{BODY}|migran\w+|jaqueca|cefalea|punxad\w+|pinchazo\w*)\b",
    "infection": r"\b(?:grip|gripe|constipa\w+|refreda\w+|resfria\w+|covid|gastro\w*)\b",
    "vision": r"\b(?:doble|borros\w*|nublad\w+|cansad\w+)\b",
    "mobility": r"\b(?:caigut|caido|caida|coixejo|cojeo|ensopego|tropiezo|equilibri\w*)\b",
    "thermal_exposure": r"\b(?:calor\w*|xafogor|bochorno|fred|frio)\b",
}

NEGATORS = r"(?<!de )(?<!el )(?<!al )(?<!del )\bcap\b|\b(?:no|sense|sin|gens|ningun|ninguna|tampoc|tampoco|ni|nada de)\b"
# Entre la negació i el símptoma només hi pot haver farciment; altrament la negació és dubtosa.
FILLER = set("""tinc tengo tingut tenido tenim tenemos he hi ha has han hay hace fa fet estic estoy estat estado em me m
sento siento noto notat notado sentit sentido trobo trobat encuentro encontrado presento presentat gens cap de d del la el les las los els
un una unes uns en n pas ningun ninguna gota res nada ni avui hoy ara ahora ja ya sensacio sensacion problema problemes problemas
dificultat dificultad dificultats dificultades simptomes sintomas alteracions alteraciones mica gaire massa tan tanto
tanta muy molt molta molts moltes mucho mucha muchos muchas demasiado passat pasado""".split())
HEDGES = set("gaire massa tan tanto tanta muy molt molta molts moltes mucho mucha muchos muchas demasiado".split())

INTENSITY = re.compile(
    r"\b(?:(?P<low>molt poc|molt poca|muy poco|muy poca|una mica|una miqueta|un poc|un poco|un pelin|un pel|poquet|"
    r"poquito|algo de|algo|lleu|leve|lleugerament|ligeramente|lleuger\w*|liger[oa]|suaus?|suaves?|poc|poca|poco|"
    r"baix|baixa|baja)|"
    r"(?P<mid>bastant|bastanta|bastants|bastantes|bastante|forca|prou|moderat|moderada|moderado|moderats)|"
    r"(?P<high>moltiss?im\w*|muchisim\w*|molt|molta|molts|moltes|mucho|mucha|muchos|muchas|muy|super|fort|forta|forts|"
    r"fortes|fuertes?|intens\w*|alt|alta|alto|insuportable|insoportable|horrible|terrible|brutal|fatal|massa|demasiado|"
    r"horroros\w*|espantos\w*|bestial|tremend\w*|de mil dimonis|de nassos|que no puc mes|"
    r"un monton|un munt|una barbaritat|una barbaridad|mogollon))\b")
LEVELS = {"low": 1, "mid": 2, "high": 3}
# Paraules que poden separar un intensificador del símptoma que modifica.
LINKS = set("""de d l la el les las los els un una i sensacio sensacion estic estoy tinc tengo tenim me em m noto
siento sento pero que""".split())
COMPARATIVE = re.compile(r"\b(?:mes|mas|menys|menos)\b")
POST_NEGATION = (r"\s*(?:no(?: en)?(?: (?:tinc|tenim|he tingut|tengo))?(?: pas)?(?: gens| gota| cap| res)?|"
                 r"res|gens|nada|cap|ningun[oa]?|zero|cero)\s*")
YESTERDAY = r"\b(?:ahir|ayer|anteayer|la setmana passada|la semana pasada)\b"
STILL_ABOUT_TODAY = (r"\b(?:des d'ahir|desde ayer|que ahir|que ayer|ahir a la nit|ayer por la noche|ayer noche|"
                     r"dorm\w*|durm\w*|nit|noche)\b")


def _negation(left, term, right, previous):
    """False: no negat. True: negat clarament. None: negació dubtosa."""
    # «No em puc concentrar gens»: el «gens» reforça la dificultat, no la nega.
    if re.fullmatch(POST_NEGATION, right) and not re.search(r"\bno\b", term):
        return True
    if previous is True and re.fullmatch(r"\s*o\s*", left):
        return True
    negators = list(re.finditer(NEGATORS, left))
    if not negators:
        return False
    words = re.findall(r"\w+", left[negators[-1].end():])
    if set(words) - FILLER or set(words) & HEDGES:
        return None
    return True


def _intensity(left, right, has_next):
    before = list(INTENSITY.finditer(left))
    if before:
        if set(re.findall(r"\w+", left[before[-1].end():])) - LINKS:
            before = []
        elif COMPARATIVE.search(left):
            return None
        else:
            return LEVELS[before[-1].lastgroup]
    after = re.match(r"\s*(?:(?:es|esta|era|estan|son|molt i|muy y|en tinc)\s+)?" + INTENSITY.pattern, right)
    # «dolor amb molt de cansament»: l'intensificador és del símptoma següent.
    if after and not (has_next and re.fullmatch(r"(?:\s+de)?\s*", right[after.end():])):
        return LEVELS[after.lastgroup]
    return None


def _join_dislocations(text):
    """«De febre, no en tinc» i «No en tinc. De febre.» són una sola afirmació."""
    text = re.sub(r"(^|[.!?;,] ?)(de [a-z' ]{3,30}?)[.,;] (?=(?:no )?(?:en tinc|n'))", r"\1\2 ", text)
    return re.sub(r"\b((?:no )?(?:en tinc|n'he)[a-z' ]{0,30}?)[.,;] (?=de )", r"\1 ", text)


def _clauses(sentence):
    parts = re.split(r"(,|\b(?:pero|sino|i|y|e|ni|aunque|encara que|tambe|tambien)\b)", sentence)
    separator, carry = None, ""
    for index, part in enumerate(parts):
        part = part.strip()
        if index % 2:
            separator = part
        elif part:
            clause = carry + ("ni " if separator == "ni" else "") + part
            # «Ahir, ...»: la data acompanya la frase següent.
            carry = f"{part} " if re.fullmatch(YESTERDAY, part) else ""
            if not carry:
                yield clause


def _severity(clause, found):
    matches = []
    for intense, terms in ((True, INTENSE_TERMS), (False, TERMS)):
        for item, pattern in terms.items():
            matches += [(match.start(), match.end(), item, intense)
                        for match in re.finditer(rf"\b(?:{pattern})(?!\w)", clause)]
    # Sense solapaments: primer el que comença abans i, a igualtat, el més llarg.
    kept = []
    for match in sorted(matches, key=lambda match: (match[0], -match[1])):
        if not kept or match[0] >= kept[-1][1]:
            kept.append(match)

    previous_end, previous_negated = 0, False
    for index, (start, end, item, intense) in enumerate(kept):
        has_next = index + 1 < len(kept)
        left = clause[previous_end:start]
        right = clause[end:kept[index + 1][0] if has_next else len(clause)]
        previous_end = end
        term = clause[start:end]
        negated = previous_negated = _negation(left, term, right, previous_negated)
        # «No em fa gaire mal» no és el mateix que no tenir-ne gens.
        if negated and set(re.findall(r"\w+", term)) & HEDGES:
            negated = None
        if item == "medication_change" and re.search(r"\bno\b", term):
            value = 0
        elif negated is None or (negated and intense):
            # «No estic esgotat» no vol dir que no hi hagi gens de fatiga.
            value = None
        elif negated:
            partial = item in PARTIAL and re.search(PARTIAL[item], term)
            if item == "pain":
                partial = partial or re.search(rf"\b(?:{BODY})\b", re.sub(NEGATORS, " ", left + right)) \
                    or re.match(rf"\s*(?:mal\s+)?(?:de |d'|{ARTICLE} )", right)
            value = "partial" if partial else 0
        elif item in TERNARY_IDS:
            # «De febre, no en tinc gaire» queda per confirmar.
            value = None if re.match(r"\s*no\b", right) else 1
        else:
            value = _intensity(left, right, has_next)
            # «Em costa molt caminar»: la intensitat va dins de la mateixa expressió.
            inside = INTENSITY.search(term) if item in ("concentration", "mobility", "pain") else None
            if value is None and inside:
                value = LEVELS[inside.lastgroup]
            if value is None and intense and not COMPARATIVE.search(left):
                value = 3
        found.setdefault(item, set()).add(value)


def _sleep(clause, found):
    night = r"(?: (?:aquesta nit|esta noche|en tota la nit|en toda la noche|de res|de nada))?"
    if re.search(r"\b(?:gairebe|quasi|casi) no\b.*\b(?:dorm\w*|pegat|aclucat)", clause):
        value = 1
    elif re.search(r"\bno (?:he|vaig) (?:pegat|aclucat) (?:l')?ull\b|\bno he pegado ojo\b|"
                 rf"\bno (?:n')?(?:he|vaig) (?:dormit|dormido|dormir)(?: res| gens| nada)?{night}$|"
                 rf"\bno (?:n')?(?:he|vaig) pogut dormir (?:res|gens){night}$", clause):
        value = 0
    elif re.search(r"\b(?:mala nit|mala noche|nit fatal|noche fatal|nit horrible|noche horrible)\b", clause):
        value = 0 if re.search(r"\b(?:fatal|horrible)\b", clause) else 1
    elif re.search(r"\b(?:ganes de dormir|ganas de dormir)\b", clause) or not re.search(
            r"\b(?:dormit|dormido|dormi|dormo|duermo|dormir|descansat|descansado|descanse|insomni|insomnio|"
            r"despertat (?:moltes|diverses|unes quantes|molts cops|a les|cada|durant)|desvetllat|desvetllada|"
            r"qualitat del son|calidad (?:del|de) sueno|el sueno|el son|he tingut (?:un )?(?:bon |mal )?son)\b", clause):
        return
    elif re.search(r"\b(?:insomni|insomnio)\b", clause):
        value = None
    elif re.search(r"\b(?:fatal|molt malament|muy mal|horrible|gens be|nada bien|molt baixa|muy baja|molt dolent\w*|"
                   r"muy mal[oa]|pessim\w*|pesim\w*)\b", clause):
        value = 0
    elif re.search(r"\bno\b.*\b(?:be|bien|gaire|massa|mucho|prou|suficient\w*)\b", clause):
        value = 1
    elif re.search(r"\bno\b", clause):
        value = None
    elif re.search(r"\b(?:molt be|muy bien|de meravella|de maravilla|genial|molt bon\w*|muy buen\w*|estupend\w*|com un (?:soc|tronc|lliro|angel\w*)|de conya|de fabula|"
                   r"d'allo mes be)\b", clause):
        value = 3
    elif re.search(r"\b(?:malament|mal|poc|poco|dolent\w*|mala|malo|baix|baixa|bajo|baja)\b", clause):
        value = 1
    elif re.search(r"\b(?:be|bien|bon|bo|bona|buen|bueno|buena)\b", clause):
        value = 2
    else:
        value = None
    found.setdefault("sleep_quality", set()).add(value)


def _mood(clause, found):
    words = {
        0: r"tristiss?im\w*|ensorrat|ensorrada|enfonsat|enfonsada|hundid[oa]|(?:anim|moral) (?:per terra|pels terres|por los suelos)",
        1: r"trista?|tristos|tristes?|deprimit|deprimida|deprimid[oa]|desanimad[oa]|desanimat|desanimada|decaigut|"
           r"decaiguda|decaid[oa]|de mal humor|mal humor|de bajon|bajon|de baixon|moix|moixa|xof|plorant|llorando|"
           r"(?:ganes|ganas) de (?:plorar|llorar)|(?:sense|sin|poc|poco) (?:anim|animos)|(?:mal|baix) d'anim|"
           r"(?:mal|bajo) de animo|de mala (?:lluna|llet|hostia)|de mal rotllo|depre|plof",
        2: r"animat|animada|animad[oa]|content|contenta|contento|alegre|feliz|felic|de bon humor|de buen humor|"
           r"bon humor|buen humor|de bon rotllo|de bona lluna",
    }
    for level, pattern in words.items():
        match = re.search(rf"\b(?:{pattern})\b", clause)
        if match:
            break
    else:
        generic = re.search(r"\b(?:estat d'anim|estado de animo|d'anim|de animo|anim|animo|humor)\b", clause)
        if not generic:
            return
        rest = clause[:generic.start()] + " " + clause[generic.end():]
        if re.search(NEGATORS, rest):
            value = None
        elif re.search(r"\b(?:molt|muy) (?:baix|baixa|bajo|baja|mal|mala|malo|dolent\w*)\b", rest):
            value = 0
        elif re.search(r"\b(?:baix|baixa|bajo|baja|mal|mala|malo|dolent\w*)\b", rest):
            value = 1
        elif re.search(r"\b(?:molt|muy) (?:bo|bon|bona|be|buen|bueno|buena|bien|alt|alto)\b", rest):
            value = 3
        elif re.search(r"\b(?:bo|bon|bona|be|buen|bueno|buena|bien|alt|alto)\b", rest):
            value = 2
        else:
            value = None
        found.setdefault("mood", set()).add(value)
        return
    left = clause[:match.start()]
    strong = re.search(r"\b(?:molt|muy|super)\s+$", left)
    if re.search(NEGATORS, left) or COMPARATIVE.search(left):
        value = None
    elif level == 1:
        value = 0 if strong else 1
    elif level == 2:
        value = 3 if strong else 2
    else:
        value = 0
    found.setdefault("mood", set()).add(value)


def _activity(clause, found):
    none = (r"\b(?:no (?:he fet (?:res d'|gens d'|cap )?(?:exercici|esport|activitat)|he hecho (?:nada de )?"
            r"(?:ejercicio|deporte|actividad)|he sortit de casa|he salido de casa|me he movido|m'he mogut|"
            r"he caminat gens|he caminado nada|m'he pogut (?:aixecar|aixecat|llevar|llevat) del (?:llit|sofa)|"
            r"he caminat gens|me he levantado (?:de la cama|del sofa)|m'he aixecat del (?:llit|sofa))|"
            r"(?:tot el dia|todo el dia) (?:al llit|al sofa|en la cama|en el sofa|estirat|estirada|tumbad[oa]|acostad[oa])|"
            r"(?:activitat|actividad)(?: fisica)? (?:cap|ninguna|nula))(?!\w)")
    if re.search(none, clause):
        value = 0
    elif re.search(r"\b(?:he caminat|he caminado|he andado|he paseado|he passejat|he corregut|he corrido|he nedat|"
                   r"he nadado|sortit a (?:caminar|passejar|correr)|salido a (?:caminar|andar|pasear|correr)|"
                   r"(?:he fet|he hecho) (?:[\w']+ ){0,3}?(?:d')?(?:exercici|esport|ejercicio|deporte|ioga|yoga|pilates|bici\w*)|"
                   r"(?:he anat|he ido) (?:a (?:caminar|passejar|correr|nedar)|al gimnas|al gimnasio|en bici\w*)|"
                   r"he fet (?:una|un) (?:volta|passeig|passejada|caminada)|m'he mogut|activitat|actividad)\b", clause):
        match = None if re.search(r"\bno\b|\bgaire\b", clause) else INTENSITY.search(clause)
        value = LEVELS[match.lastgroup] if match else None
    else:
        return
    found.setdefault("activity", set()).add(value)


def _day_answers(clause):
    """Retorna (avui com sempre, empitjorament o None)."""
    state = r"(?:estic|vaig|em trobo|em sento|estoy|me encuentro|me siento|tot|todo)"
    same = (r"(?:igual que (?:sempre|cada dia|de costum)|com sempre|com de costum|com cada dia|com normalment|com habitualment|como siempre|como de costumbre|"
            r"como cada dia|como normalmente|normal)")
    usual = bool(re.search(rf"\b{state} (?:esta |va )?(?:mes o menys |mas o menos )?{same}\b(?! (?:de|d'))|"
                           r"^(?:avui |hoy )?(?:com sempre|como siempre|lo de siempre)(?: avui| hoy)?$", clause)) \
        and not re.search(r"\bno\b", clause)
    worse = re.search(r"\b(?:empitjorat|empitjorant|empeorado|empeorando|a pitjor|a peor|pitjor que|peor que|"
                      r"mes (?:fotut|fotuda|malament|xafat|xafada) que (?:de costum|sempre|normalment)|"
                      r"(?:estic|vaig|m'he llevat|m'he aixecat|em trobo|em sento|estoy|me encuentro|me siento|avui|hoy) "
                      r"(?:\w+ ){0,2}?(?:pitjor|peor))\b",
                      clause)
    # «Pitjor que ahir» no diu res respecte a l'habitual.
    if not worse or re.search(r"\bque (?:ahir|ayer)\b", clause):
        return usual, None
    return usual, not re.search(r"\bno\b", clause[:worse.start()])


def _whole_clause(clause, found):
    """Noms curts del registre que sols serien ambigus dins d'una frase."""
    names = {"medication_change": r"(?:la )?(?:medicacio|medicacion)", "sleep_quality": r"(?:el )?(?:son|sueno)"}
    for item, pattern in names.items():
        if re.fullmatch(pattern, clause):
            found.setdefault(item, set()).add(None)


def extract(transcript):
    found = {}
    usual = False
    worsening = set()
    for sentence in re.split(r"[.;:!?¿¡]+", _join_dislocations(_fix_typos(normalize(transcript)))):
        for clause in _clauses(sentence):
            # Allò d'ahir o hipotètic no és el registre d'avui.
            if re.search(r"^(?:por si|per si|en cas de|en caso de|si (?:tinc|tengo|tingues|tuviera))\b", clause) \
                    or (re.search(YESTERDAY, clause) and not re.search(STILL_ABOUT_TODAY, clause)):
                continue
            _severity(clause, found)
            _sleep(clause, found)
            _mood(clause, found)
            _activity(clause, found)
            _whole_clause(clause, found)
            same, worse = _day_answers(clause)
            usual = usual or same
            if worse is not None:
                worsening.add(worse)

    values, mentioned = {}, []
    for item, seen in found.items():
        # Negar una forma concreta no contradiu el que s'hagi dit del símptoma.
        seen = seen - {"partial"} or {None}
        # «Estic cansat, molt cansat»: esmentar-lo sense nivell no anul·la el nivell dit.
        if seen - {None} and 0 not in seen:
            seen = seen - {None}
        if len(seen) == 1 and None not in seen:
            values[item] = next(iter(seen))
        else:
            mentioned.append(item)
    return {
        "values": values,
        "mentioned": mentioned,
        "usual": usual,
        "worsening": next(iter(worsening)) if len(worsening) == 1 else None,
    }
