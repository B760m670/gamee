"""Handle the launcher ANR that sometimes appears during a fresh AVD boot."""
import re


def dismiss_stalled_launcher(tree, adb):
    system = [n for n in tree.iter('node') if n.get('package') == 'android']
    if not any('Quickstep' in n.get('text', '') for n in system):
        return False
    # Close only the stalled AVD home screen, never a SpiritChat dialog.
    close = next((n for n in system if n.get('resource-id') == 'android:id/aerr_close'
                  or n.get('text') == 'Close app'), None)
    if close is None:
        return False
    x, y, x2, y2 = map(int, re.findall(r'\d+', close.get('bounds')))
    adb('shell', 'input', 'tap', (x+x2)//2, (y+y2)//2)
    print('Closed stalled Quickstep on the test emulator', flush=True)
    return True
