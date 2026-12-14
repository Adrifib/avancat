# Demà, millor

Bibliografía de partida para el reto del Hospital del Mar. La demo propone una app web móvil instalable (PWA) con pronóstico personal de fatiga y diario de gastos y cuidados asociados a la esclerosis múltiple. [Enunciado oficial](https://www.fib.upc.edu/ca/la-marato)

La [guía de evidencia de Demà, millor](dema-millor-guia-evidencia.md) amplía el diseño accesible, los incentivos, la meteorología, la evaluación del pronóstico, los costes y la privacidad.

## Papers de partida

- **Powell et al. (2017).** Usan evaluaciones momentáneas para estudiar cómo varía la fatiga a lo largo del día. Podemos tomar un registro breve a horas comparables y conservar la hora junto al valor. [Tracking daily fatigue fluctuations in multiple sclerosis](https://pmc.ncbi.nlm.nih.gov/articles/PMC5613039/)
- **Moebus et al. (2024).** Usan modelos aditivos para relacionar fatiga percibida con actividad, sueño y otras señales. Podemos probar un modelo interpretable con el historial disponible a la hora de emitir un pronóstico para el día siguiente. Esa predicción a 24 horas sería un experimento propio. [Meaningful digital biomarkers derived from wearable sensors](https://pmc.ncbi.nlm.nih.gov/articles/PMC10867654/)
- **Xu y Xie (2023).** Proponen intervalos de predicción conformales para series temporales. Con suficientes observaciones, podemos calibrar un rango con errores previos y medir su cobertura y anchura en días posteriores. [Sequential Predictive Conformal Inference for Time Series](https://proceedings.mlr.press/v202/xu23r.html)
- **Oreja-Guevara et al. (2017).** El estudio español recoge consumo de recursos y cuidados informales. Podemos trasladar sus categorías a un diario que distinga gasto pagado, horas de cuidado y el estado de cada ayuda solicitada. [New insights into the burden and costs of multiple sclerosis in Europe — Results for Spain](https://journals.sagepub.com/doi/10.1177/1352458517708672)

## Actividad e interferencia en la vida diaria

1. **Kratz et al. (2019).** Estudian asociaciones temporales entre actividad y síntomas dentro de una misma persona. La relación entre actividad y fatiga varía según la hora. Podemos usar la actividad de las últimas horas, su diferencia respecto a lo habitual para esa persona y la hora del día. En el visor se mostrarían asociaciones observadas en ese historial. [Daily Temporal Associations Between Physical Activity and Symptoms in Multiple Sclerosis](https://academic.oup.com/abm/article/53/1/98/4985545)
2. **Sharma et al. (2025).** Estudian por separado la intensidad de la fatiga y su interferencia con la vida diaria. Podemos recoger ambas con dos preguntas y mostrar su evolución semanal. El conjunto abierto de Gashi sirve como referencia de intensidad con `fatigueVAS.csv`, en la escala de origen. Para evaluar un pronóstico de interferencia hace falta recoger esa segunda variable. [Determining minimal clinically important differences in ecological momentary assessment measures of fatigue](https://doi.org/10.1007/s11136-025-03948-5) · [Datos en Zenodo](https://zenodo.org/records/10497826)

## Métodos para evaluar el pronóstico

- **Ben Taieb y Hyndman (2014).** Combinan temperatura, calendario e historial para predecir demanda eléctrica con *gradient boosting*. Podemos adaptar la construcción de variables y comparar un modelo aditivo con uno de árboles que incluya actividad reciente, hora, día de la semana y previsión meteorológica conocida al emitir el pronóstico. Medir cuánto cambia el error al añadir meteorología, con el mismo corte temporal en ambos modelos. [A gradient boosting approach to the Kaggle load forecasting competition](https://robjhyndman.com/publications/kaggleloadforecasting/)
- **Van Houwelingen (2007).** En predicción de tiempo hasta un evento, el *landmarking* actualiza cada estimación a partir de la información disponible en una fecha de referencia. Para la fatiga, podemos reutilizar la regla temporal. Fijar una hora diaria de emisión, reconstruir el historial y el pronóstico meteorológico disponibles a esa hora y cotejar la estimación con el registro del día siguiente. [Dynamic Prediction by Landmarking in Event History Analysis](https://onlinelibrary.wiley.com/doi/full/10.1111/j.1467-9469.2006.00529.x)
- **Saxena et al. (2008).** Generan series sintéticas de sensores para probar algoritmos de pronóstico en condiciones controladas. Podemos aplicar ese diseño de prueba a perfiles de fatiga fluctuante. Simular varios días sin anotaciones y una interrupción de la meteorología, y comprobar cómo reacciona la app cuando vuelven a llegar datos. [Damage propagation modeling for aircraft engine run-to-failure simulation](https://ieeexplore.ieee.org/abstract/document/4711414)

## Implementación y prueba

**Primera versión.** Pronosticar intensidad de fatiga para la franja de 16:00 a 20:00 del día siguiente. Comparar con el último registro en esa franja y con la media móvil personal. Entrenar con días anteriores y evaluar en días posteriores. Para medir si funciona en personas nuevas, reservar también participantes completos. Mostrar error absoluto medio y número de días evaluables. Probar el modelo con y sin pronósticos de Open-Meteo sobre los mismos perfiles sintéticos.

**Combinación ampliada.** Kratz y Powell orientan qué medir y cuándo. Moebus aporta un modelo interpretable, Ben Taieb y Hyndman un modelo para comparar y Xu y Xie un método para cuantificar incertidumbre. Como módulo de producto, el diario de costes puede mostrar gastos y horas de cuidado junto a las fechas de solicitud y resolución de ayuda.
