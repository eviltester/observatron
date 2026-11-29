import {onCLS, onINP, onLCP} from 'web-vitals/attribution';

globalThis.observeObservatronVitals = callback => {
    const options = {reportAllChanges: true};
    onCLS(({value, rating, attribution}) => callback('CLS', value, rating, attribution.largestShiftTarget), options);
    onINP(({value, rating, attribution}) => callback('INP', value, rating, attribution.interactionTarget), options);
    onLCP(({value, rating, attribution}) => callback('LCP', value, rating, attribution.element), options);
};
