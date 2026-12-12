/* Web Audio effect, strictly opt-in. It is NOT a Dolby encoder or passthrough. */
export function theatreSourceAllowed(element) {
  return Boolean(element && !element.mediaKeys && (String(element.currentSrc || '').startsWith('blob:') || element.crossOrigin === 'anonymous'));
}
export function makeTheatreGraph(context, requested) {
  if (!['surround', 'stereo'].includes(requested)) throw new Error('Unknown sound mode');
  const output = context.destination;
  if (requested === 'surround' && Number(output.maxChannelCount) < 6) throw new Error('This browser does not expose 5.1 output. Try Theatre Stereo or the soundbar’s surround mode.');
  if (requested === 'surround') output.channelCount = 6;
  const splitter = context.createChannelSplitter(2);
  splitter.channelCount = 2; splitter.channelCountMode = 'explicit'; splitter.channelInterpretation = 'speakers';
  const merger = context.createChannelMerger(requested === 'surround' ? 6 : 2);
  const connect = (outputIndex, targetIndex, amount, delaySeconds = 0) => {
    const gain = context.createGain(); gain.gain.value = amount;
    if (delaySeconds) { const delay = context.createDelay(0.1); delay.delayTime.value = delaySeconds; splitter.connect(delay, outputIndex); delay.connect(gain); }
    else splitter.connect(gain, outputIndex);
    gain.connect(merger, 0, targetIndex);
  };
  if (requested === 'surround') {
    // FL, FR, C, LFE, SL, SR. No synthetic LFE; receiver handles bass management.
    connect(0, 0, 0.70); connect(1, 1, 0.70);
    connect(0, 2, 0.23); connect(1, 2, 0.23);
    connect(0, 4, 0.28, 0.022); connect(1, 5, 0.28, 0.029);
  } else {
    connect(0, 0, 0.80); connect(1, 1, 0.80);
    connect(1, 0, 0.12, 0.020); connect(0, 1, 0.12, 0.027);
  }
  merger.connect(output);
  return splitter;
}
