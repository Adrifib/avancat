# Seguiment de vuit patologies

Abast de la sessió dema-patologies-01, 12 de desembre de 2026. La [Fundació La Marató](https://3cat.cat/tv3/marato/es/2026/390/) tracta les malalties neurodegeneratives i neuromusculars. Aquest pilot cobreix vuit diagnòstics concrets. Altres demències, parkinsonismes atípics, altres distròfies i neuropaties hereditàries requereixen perfils propis. Evitem assignar-los automàticament a un diagnòstic semblant.

## Què preguntem i què significa un canvi

Registrem intensitat percebuda, moment d'inici, durada, impacte funcional i diferència respecte de l'estat habitual. Els dominis següents orienten preguntes originals. Les respostes de l'app no equivalen a les escales clíniques dels articles. Una dada absent queda sense valorar. El zero indica que la persona ha respost que no hi ha símptoma.

| Patologia | Preguntes prioritàries | Interpretació i límits | Evidència |
|---|---|---|---|
| Esclerosi múltiple (ms) | Fatiga, vista, sensibilitat, força, marxa, febre i calor | Un possible brot comporta símptomes nous o agreujats que duren almenys 24 h sense febre o infecció. La calor o la infecció poden reactivar símptomes previs. El registre no confirma un brot ni implica esperar per consultar. | [Wang et al., revisió clínica](https://pmc.ncbi.nlm.nih.gov/articles/PMC6223639/) |
| Alzheimer (alzheimer) | Memòria, orientació, canvis de conducta i ajuda per a tasques quotidianes | L'evolució funcional es valora al llarg del temps. La confusió d'inici sobtat exigeix valoració urgent i no s'ha d'atribuir automàticament a la demència. | [Cohort ALSOVA, cognició i autonomia](https://pubmed.ncbi.nlm.nih.gov/29889073/), [conducta](https://pubmed.ncbi.nlm.nih.gov/31656211/), [NHS](https://www.nhs.uk/symptoms/confusion/) |
| Parkinson (parkinson) | Lentitud, rigidesa, tremolor, mobilitat i moments de pitjor funció | Registrar quan la persona percep un període OFF o moviments involuntaris i si limiten l'activitat. Un resum diari perd fluctuacions horàries i no permet decidir canvis de pauta. | [Hauser et al., diari funcional](https://pubmed.ncbi.nlm.nih.gov/10803796/) |
| ELA (als) | Parla, deglució, mobilitat, autonomia i respiració | El canvi funcional o respiratori pot requerir suport i revisió. No inferir supervivència ni classificar una davallada com a brot. | [Cedarbaum et al., ALSFRS-R](https://pubmed.ncbi.nlm.nih.gov/10540002/) |
| Huntington (huntington) | Moviments involuntaris, equilibri, cognició, conducta i autonomia | Separar canvis motors, cognitius i conductuals. Una variació de la corea per si sola no indica el canvi funcional global. | [Huntington Study Group, UHDRS](https://pubmed.ncbi.nlm.nih.gov/8684382/) |
| Duchenne (duchenne) | Força, mobilitat habitual, cansament, capacitat de tossir i respiració | Comparar amb la funció pròpia i els suports habituals. No penalitzar qui no camina. Una dificultat respiratòria aguda no s'ha de tractar com una fluctuació normal. | [Grup de treball DMD, seguiment respiratori](https://pubmed.ncbi.nlm.nih.gov/20597083/) |
| Miastènia gravis (mg) | Fatigabilitat, parpelles caigudes, visió doble, veu, deglució i respiració | La debilitat pot fluctuar. Dificultat greu per respirar o empassar pot indicar una crisi i necessita assistència urgent. | [MG-ADL](https://pubmed.ncbi.nlm.nih.gov/23252905/), [NHS](https://www.nhs.uk/conditions/myasthenia-gravis/symptoms/) |
| Atròfia muscular espinal (sma) | Força, capacitat funcional habitual, deglució, tos i respiració | Interpretar els canvis segons funció basal i suports. Un problema respiratori o d'alimentació pot requerir valoració ràpida. | [Consens multidisciplinari sobre AME](https://pubmed.ncbi.nlm.nih.gov/39908680/) |

Davant dificultat respiratòria greu, ennuegament greu o confusió sobtada cal demanar ajuda urgent al 112. No esperar a completar un diari. La previsió no és triatge. L'app no prescriu, modifica tractaments ni substitueix l'equip assistencial. En menors i persones amb suport cal revisar el consentiment i la representació abans d'implantar-la amb dades reals.

## Fonts per estudiar predictors i condicions de reutilització

| Recurs | Aplicació possible | Barrera per entrenar una previsió individual |
|---|---|---|
| [PhysioNet, Gait in Neurodegenerative Disease v1.0.0](https://physionet.org/content/gaitndd/1.0.0/), ODC Attribution 1.0 | Marxa en Parkinson (15 persones), Huntington (20), ELA (13) i controls (16). Comparar variabilitat de la marxa. | Registres instrumentals breus sense etiqueta de canvi percebut l'endemà. |
| [UCI Parkinsons Telemonitoring](https://archive.ics.uci.edu/dataset/189/parkinsons+telemonitoring), CC BY 4.0 | 5.875 registres de veu de 42 persones durant sis mesos. Permet estudiar trajectòries i separació per persona. | UPDRS interpolada i veu no identifiquen episodis OFF a curt termini. |
| [CDC, indicadors de deteriorament cognitiu](https://data.cdc.gov/Healthy-Aging/Alzheimer-s-Disease-and-Healthy-Aging-Indicators-C/jhd5-u276) | Context poblacional per a memòria i autonomia. | Dades agregades, declivi subjectiu sense confirmació d'Alzheimer. |
| [Orphanet, fenotips HPO](https://sciences.orphadata.com/phenotypes/), [CC BY 4.0](https://sciences.orphadata.com/orphanet-scientific-knowledge-files/) | Contrast de dominis de Duchenne, AME, miastènia, Huntington i ELA segons el subtipus. [CDC MD STARnet](https://www.cdc.gov/muscular-dystrophy/research/summary.html) aporta context sobre distròfies. | Freqüència d'un signe en una patologia no és risc individual futur. Els resums públics no donen accés lliure a historials. |
| [NCBI GEO GSE41890](https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE41890) | Context de recerca sobre EM en remissió i recaiguda. | Expressió gènica aliena a l'autoregistre. No s'incorporen mostres ni s'infereix activitat inflamatòria. |

Les fonts són referències per al disseny. No s'han importat historials ni entrenat models amb aquestes cohorts. No s'ha identificat una cohort oberta compatible amb el mateix qüestionari, horitzó i etiqueta per a totes vuit malalties. Les mètriques sintètiques d'EM no s'extrapolen.

## Criteris de validació

- Separar persones i temps en entrenament i avaluació. Congelar la predicció abans del període objectiu. Una confirmació absent no equival a absència d'empitjorament.
- Comparar l'índex personal amb persistència i nivell habitual. Avaluar per malaltia, cobertura, nombre de dies vàlids, qualitat de l'etiqueta i falses alertes. Amb dades escasses cal abstenir-se.
- Un índex experimental de canvi no té interpretació probabilística. Abans d'usar probabilitats cal una cohort independent, revisió clínica, calibratge, Brier i intervals d'incertesa per grup. No validar amb pacients ficticis.
- Provar separació de perfils, catàlegs i canals, permisos vigents i revocats, informes i PDF, i persistència després de reiniciar. No mostrar el diagnòstic d'una persona al perfil públic del fòrum.
